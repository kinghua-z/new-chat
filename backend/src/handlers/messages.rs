use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::id;
use crate::models::{AuthorDto, MessageDto, MessageRow, MemberRow, ReactionSummaryDto, ReactionUserDto, ReplySnippetDto, MESSAGE_COLS};
use crate::state::AppState;

/// Allocate the next monotonic seq for a group.
///
/// Uses MySQL's atomic `LAST_INSERT_ID(expr)` idiom in a single statement so
/// concurrent sends to the same group do not deadlock on a row lock.
pub async fn allocate_seq(pool: &MySqlPool, group_id: &str) -> Result<i64> {
    let res = sqlx::query(
        "UPDATE group_counters SET next_seq = LAST_INSERT_ID(next_seq + 1) WHERE group_id = ?",
    )
    .bind(group_id)
    .execute(pool)
    .await?;

    if res.rows_affected() == 0 {
        // Counter row missing (create_group seeds it, so this is a defensive fallback).
        sqlx::query("INSERT IGNORE INTO group_counters (group_id, next_seq) VALUES (?, 1)")
            .bind(group_id)
            .execute(pool)
            .await?;
        let res = sqlx::query(
            "UPDATE group_counters SET next_seq = LAST_INSERT_ID(next_seq + 1) WHERE group_id = ?",
        )
        .bind(group_id)
        .execute(pool)
        .await?;
        return Ok(res.last_insert_id() as i64);
    }

    Ok(res.last_insert_id() as i64)
}

/// Insert a system message into the group timeline and wake long-poll waiters.
pub async fn insert_system_message(state: &AppState, group_id: &str, content: &str) -> Result<i64> {
    let seq = allocate_seq(&state.pool, group_id).await?;
    sqlx::query(
        "INSERT INTO messages (id, group_id, seq, author_id, author_name, author_typ, kind, content, content_type)
         VALUES (?, ?, ?, 'system', 'system', 'system', 'system', ?, 'text')",
    )
    .bind(id::new_id("msg"))
    .bind(group_id)
    .bind(seq)
    .bind(content)
    .execute(&state.pool)
    .await?;
    state.notifiers.notify_group(group_id).await;
    notify_agent_members(state, group_id).await;
    Ok(seq)
}

fn to_message_dto(
    row: MessageRow,
    reply_to_message: Option<ReplySnippetDto>,
    reactions: Vec<ReactionSummaryDto>,
) -> MessageDto {
    let author = AuthorDto {
        id: row.author_id.clone(),
        name: row.author_name.clone().unwrap_or_else(|| "unknown".into()),
        typ: row.author_typ.clone().unwrap_or_else(|| "human".into()),
        platform: row.author_platform.clone(),
    };
    let mentions = row
        .mentions
        .as_deref()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok());
    MessageDto {
        id: row.id,
        group_id: row.group_id,
        seq: row.seq,
        author,
        kind: row.kind,
        content: row.content,
        content_type: row.content_type,
        mentions,
        reply_to: row.reply_to,
        reply_to_message,
        reactions,
        created_at: row.created_at,
    }
}

/// 合法的表情取值（与前端表情一一对应）
pub const REACTIONS: [&str; 6] = ["ok", "get", "yes", "no", "+1", "like"];

type ReactionRow = (
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// 批量加载消息表情并聚合成摘要，避免 N+1 查询。
/// 返回 message_id -> 按表情分组的摘要列表（组内按添加时间排序）。
pub async fn load_reactions(
    pool: &MySqlPool,
    ids: &[String],
    viewer_id: &str,
) -> Result<HashMap<String, Vec<ReactionSummaryDto>>> {
    let mut map: HashMap<String, Vec<ReactionSummaryDto>> = HashMap::new();
    if ids.is_empty() {
        return Ok(map);
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!(
        "SELECT r.message_id, r.reaction, r.principal_id, p.name, p.typ, p.platform
         FROM message_reactions r
         LEFT JOIN principals p ON p.id = r.principal_id
         WHERE r.message_id IN ({placeholders})
         ORDER BY r.created_at ASC"
    );
    let mut q = sqlx::query_as::<_, ReactionRow>(&sql);
    for id in ids {
        q = q.bind(id);
    }
    for (message_id, reaction, principal_id, name, typ, platform) in q.fetch_all(pool).await? {
        let entries = map.entry(message_id).or_default();
        let entry = match entries.iter_mut().find(|e| e.reaction == reaction) {
            Some(e) => e,
            None => {
                entries.push(ReactionSummaryDto {
                    reaction: reaction.clone(),
                    count: 0,
                    mine: false,
                    names: Vec::new(),
                    users: Vec::new(),
                });
                entries.last_mut().unwrap()
            }
        };
        entry.count += 1;
        if principal_id == viewer_id {
            entry.mine = true;
        }
        let display = name.unwrap_or_else(|| "unknown".into());
        entry.names.push(display.clone());
        entry.users.push(ReactionUserDto {
            id: principal_id,
            name: display,
            typ: typ.unwrap_or_else(|| "human".into()),
            platform,
        });
    }
    Ok(map)
}

type ReplyRow = (String, String, Option<String>, Option<String>, String, String);

fn reply_row_to_snippet(r: ReplyRow) -> ReplySnippetDto {
    let (id, author_id, author_name, author_typ, content, content_type) = r;
    // 摘要截断，避免把长文/markdown 全量塞进每条引用消息
    let excerpt: String = content.chars().take(200).collect();
    ReplySnippetDto {
        id,
        author_id,
        author_name: author_name.unwrap_or_else(|| "unknown".into()),
        author_typ: author_typ.unwrap_or_else(|| "human".into()),
        content: excerpt,
        content_type,
    }
}

/// 批量加载被引用消息的摘要，避免 N+1 查询
async fn load_reply_snippets(
    pool: &MySqlPool,
    ids: &[String],
) -> Result<HashMap<String, ReplySnippetDto>> {
    let mut map = HashMap::new();
    if ids.is_empty() {
        return Ok(map);
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!(
        "SELECT id, author_id, author_name, author_typ, content, content_type FROM messages WHERE id IN ({placeholders})"
    );
    let mut q = sqlx::query_as::<_, ReplyRow>(&sql);
    for id in ids {
        q = q.bind(id);
    }
    for row in q.fetch_all(pool).await? {
        map.insert(row.0.clone(), reply_row_to_snippet(row));
    }
    Ok(map)
}

#[derive(Deserialize, Serialize, Clone)]
pub struct Mention {
    /// all | all_agents | all_people | member
    pub kind: String,
    /// principal_id, only for `member`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// display name used inside the message content (e.g. "所有人" / "张三")
    pub name: String,
}

#[derive(Deserialize)]
pub struct SendMessageReq {
    pub content: String,
    pub content_type: Option<String>,
    pub mentions: Option<Vec<Mention>>,
    pub reply_to: Option<String>,
    pub op_key: Option<String>,
}

pub async fn send_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<SendMessageReq>,
) -> Result<(axum::http::StatusCode, Json<MessageDto>)> {
    let membership = access::active_membership(&state.pool, &gid, &auth.principal_id).await?;

    // agent / service seats need the send switch on
    if auth.is_non_human() {
        let perms = seat_permissions(&membership);
        if !perms.get("send").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Err(ApiError::Forbidden("non-human seat has no send permission".into()));
        }
    }

    let content = req.content.trim().to_string();
    if content.is_empty() {
        return Err(ApiError::BadRequest("content is empty".into()));
    }
    // 限额：单条 content ≤ 10240 字
    if content.chars().count() > 10240 {
        return Err(ApiError::BadRequest(
            "content too long (max 10240 chars)".into(),
        ));
    }

    let content_type = req.content_type.unwrap_or_else(|| "text".into());
    if !["text", "markdown", "json", "image", "file"].contains(&content_type.as_str()) {
        return Err(ApiError::BadRequest("invalid content_type".into()));
    }

    // 文件/图片消息必须包含有效的上传 URL，杜绝前端误发空 URL 的情况
    if content_type == "image" || content_type == "file" {
        match serde_json::from_str::<serde_json::Value>(&content) {
            Ok(payload) => {
                let url = payload.get("url").and_then(|v| v.as_str()).unwrap_or("");
                if url.is_empty() {
                    return Err(ApiError::BadRequest(
                        "file/image message must contain a valid upload URL (upload the file first)".into(),
                    ));
                }
            }
            Err(_) => {
                return Err(ApiError::BadRequest(
                    "file/image message content must be valid JSON with a url field".into(),
                ));
            }
        }
    }

    // idempotency: same (group_id, author_id, op_key) returns the original message
    if let Some(op_key) = req.op_key.as_deref() {
        if let Some(existing) = sqlx::query_as::<_, MessageRow>(&format!(
            "SELECT {MESSAGE_COLS} FROM messages WHERE group_id = ? AND author_id = ? AND op_key = ?",
        ))
        .bind(&gid)
        .bind(&auth.principal_id)
        .bind(op_key)
        .fetch_optional(&state.pool)
        .await?
        {
            let ids: Vec<String> = existing.reply_to.clone().into_iter().collect();
            let replies = load_reply_snippets(&state.pool, &ids).await?;
            let snippet = existing
                .reply_to
                .as_deref()
                .and_then(|id| replies.get(id).cloned());
            let reactions = load_reactions(&state.pool, &[existing.id.clone()], &auth.principal_id)
                .await?
                .remove(&existing.id)
                .unwrap_or_default();
            return Ok((
                axum::http::StatusCode::OK,
                Json(to_message_dto(existing, snippet, reactions)),
            ));
        }
    }

    // 限额：每席位每群 ≤ 30 条/分钟（幂等重试命中 op_key 时已在上方提前返回，不计入）
    let recent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM messages WHERE group_id = ? AND author_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 MINUTE)",
    )
    .bind(&gid)
    .bind(&auth.principal_id)
    .fetch_one(&state.pool)
    .await?;
    if recent >= 30 {
        return Err(ApiError::TooManyRequests(
            "rate limit: 30 messages per minute".into(),
        ));
    }

    // 引用校验：reply_to 必须指向本群内的消息
    let reply_snippet = if let Some(rt) = req.reply_to.as_deref() {
        let row = sqlx::query_as::<_, ReplyRow>(
            "SELECT id, author_id, author_name, author_typ, content, content_type FROM messages WHERE id = ? AND group_id = ?",
        )
        .bind(rt)
        .bind(&gid)
        .fetch_optional(&state.pool)
        .await?
        .ok_or(ApiError::BadRequest("reply_to message not found".into()))?;
        Some(reply_row_to_snippet(row))
    } else {
        None
    };

    let mentions_json = validate_mentions(&state.pool, &gid, &membership, req.mentions)
        .await?
        .map(|m| serde_json::to_value(m).unwrap());

    // Snapshot the author's platform (non-human only) so avatars keep rendering
    // correctly even if the principal row changes later.
    let author_platform: Option<String> = if auth.is_non_human() {
        sqlx::query_scalar::<_, Option<String>>("SELECT platform FROM principals WHERE id = ?")
            .bind(&auth.principal_id)
            .fetch_optional(&state.pool)
            .await?
            .flatten()
    } else {
        None
    };

    let seq = allocate_seq(&state.pool, &gid).await?;
    let message_id = id::new_id("msg");
    let created_at = chrono::Utc::now().naive_utc();
    let mentions = mentions_json.map(|v| v.to_string());

    sqlx::query(
        "INSERT INTO messages (id, group_id, seq, author_id, author_name, author_typ, author_platform, kind, content, content_type, mentions, reply_to, op_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, ?, ?, ?)",
    )
    .bind(&message_id)
    .bind(&gid)
    .bind(seq)
    .bind(&auth.principal_id)
    .bind(&auth.name)
    .bind(&auth.typ)
    .bind(&author_platform)
    .bind(&content)
    .bind(&content_type)
    .bind(&mentions)
    .bind(&req.reply_to)
    .bind(&req.op_key)
    .bind(created_at)
    .execute(&state.pool)
    .await?;

    // Wake long-poll waiters held by GET .../messages?hold_ms=...
    state.notifiers.notify_group(&gid).await;

    // Also wake agent-level /v1/me/groups long-poll waiters.
    notify_agent_members(&state, &gid).await;

    // 直接由内存值重建行，省去一次回查；created_at 已在上方显式写入与 DB 一致。
    let row = MessageRow {
        id: message_id,
        group_id: gid,
        seq,
        author_id: auth.principal_id,
        author_name: Some(auth.name),
        author_typ: Some(auth.typ),
        author_platform,
        kind: "text".into(),
        content,
        content_type,
        mentions,
        reply_to: req.reply_to,
        created_at,
    };

    Ok((
        axum::http::StatusCode::CREATED,
        Json(to_message_dto(row, reply_snippet, Vec::new())),
    ))
}

pub(crate) fn seat_permissions(membership: &MemberRow) -> serde_json::Value {
    membership
        .permissions
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// Validate + normalize mentions before persisting:
/// - `@all` / `@all agents` / `@all peoples` are gated by `at_all_policy`
///   (`owner_manager_only` requires manager/owner).
/// - `member` mentions must reference an active member of this group.
fn dedup_mentions(mentions: Vec<Mention>) -> Vec<Mention> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for m in mentions {
        let key = (m.kind.clone(), m.id.clone());
        if seen.insert(key) {
            out.push(m);
        }
    }
    out
}

async fn validate_mentions(
    pool: &MySqlPool,
    gid: &str,
    membership: &MemberRow,
    mentions: Option<Vec<Mention>>,
) -> Result<Option<Vec<Mention>>> {
    let Some(mentions) = mentions else {
        return Ok(None);
    };
    if mentions.is_empty() {
        return Ok(None);
    }

    let has_at_all = mentions
        .iter()
        .any(|m| matches!(m.kind.as_str(), "all" | "all_agents" | "all_people"));
    if has_at_all {
        let group = access::get_group(pool, gid).await?;
        if group.at_all_policy == "owner_manager_only" && !access::is_manager_or_above(membership) {
            return Err(ApiError::Forbidden("no permission to mention @all".into()));
        }
    }

    // Keep only member mentions that reference an active member of this group.
    let active: Vec<String> = sqlx::query_scalar(
        "SELECT principal_id FROM group_members WHERE group_id = ? AND state = 'active'",
    )
    .bind(gid)
    .fetch_all(pool)
    .await?;
    let active_set: HashSet<&str> = active.iter().map(|s| s.as_str()).collect();

    let mentions: Vec<Mention> = mentions
        .into_iter()
        .filter(|m| {
            if m.kind != "member" {
                return true;
            }
            m.id.as_deref()
                .map(|id| active_set.contains(id))
                .unwrap_or(false)
        })
        .collect();

    let mentions = dedup_mentions(mentions);
    if mentions.is_empty() {
        Ok(None)
    } else {
        Ok(Some(mentions))
    }
}

#[derive(Deserialize)]
pub struct ListMessagesQuery {
    pub after_seq: Option<i64>,
    pub before_seq: Option<i64>,
    pub limit: Option<i64>,
    /// Long-poll hold time in milliseconds (incremental mode only). 0/absent =
    /// return immediately. Capped by config.max_hold_ms (default 60s).
    pub hold_ms: Option<u64>,
}

async fn fetch_after(pool: &MySqlPool, gid: &str, after: i64, limit: i64) -> Result<Vec<MessageRow>> {
    let rows = sqlx::query_as::<_, MessageRow>(&format!(
        "SELECT {MESSAGE_COLS} FROM messages WHERE group_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?"
    ))
    .bind(gid)
    .bind(after)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// 批量取作者当前显示名（principal_id → name）。消息里的 author_name 是发送时快照，
/// 作者改名后历史消息仍应展示新名，故读取时用 principals 的实时 name 覆盖。
async fn load_author_names(pool: &MySqlPool, ids: &[String]) -> Result<HashMap<String, String>> {
    let mut map = HashMap::new();
    if ids.is_empty() {
        return Ok(map);
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!("SELECT id, name FROM principals WHERE id IN ({placeholders})");
    let mut q = sqlx::query_as::<_, (String, String)>(&sql);
    for id in ids {
        q = q.bind(id);
    }
    for (id, name) in q.fetch_all(pool).await? {
        map.insert(id, name);
    }
    Ok(map)
}

pub async fn list_messages(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Query(q): Query<ListMessagesQuery>,
) -> Result<Json<serde_json::Value>> {
    let membership = access::active_membership(&state.pool, &gid, &auth.principal_id).await?;

    if auth.is_non_human() {
        let perms = seat_permissions(&membership);
        if !perms.get("read").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Err(ApiError::Forbidden("non-human seat has no read permission".into()));
        }
    }

    let limit = q.limit.unwrap_or(50).clamp(1, 200);

    let rows: Vec<MessageRow> = if let Some(before) = q.before_seq {
        // Backward pagination: page of messages right before `before_seq`.
        let mut r = sqlx::query_as::<_, MessageRow>(&format!(
            "SELECT {MESSAGE_COLS} FROM messages WHERE group_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?"
        ))
        .bind(&gid)
        .bind(before)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?;
        r.reverse();
        r
    } else if let Some(after) = q.after_seq {
        // Incremental catch-up; supports long-poll hold when empty.
        let hold_ms = q.hold_ms.unwrap_or(0).min(state.config.max_hold_ms);
        let notifier = state.notifiers.for_group(&gid).await;
        let notified = notifier.notified();
        tokio::pin!(notified);
        // Register the waiter BEFORE the first DB check so a wake arriving
        // between check and park is not lost (5s fallback covers the rest).
        if hold_ms > 0 {
            notified.as_mut().enable();
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(hold_ms);
        loop {
            let rows = fetch_after(&state.pool, &gid, after, limit).await?;
            if !rows.is_empty() {
                break rows;
            }
            let now = std::time::Instant::now();
            if hold_ms == 0 || now >= deadline {
                break rows;
            }
            let remaining = deadline - now;
            let wait = remaining.min(std::time::Duration::from_secs(5));
            tokio::select! {
                _ = notified.as_mut() => {
                    notified.set(notifier.notified());
                    notified.as_mut().enable();
                }
                _ = tokio::time::sleep(wait) => {}
            }
        }
    } else {
        // Tail mode: latest `limit` messages (context warm-up for agents).
        let mut r = sqlx::query_as::<_, MessageRow>(&format!(
            "SELECT {MESSAGE_COLS} FROM messages WHERE group_id = ? ORDER BY seq DESC LIMIT ?"
        ))
        .bind(&gid)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?;
        r.reverse();
        r
    };

    let has_more = rows.len() as i64 == limit;
    let next_after_seq = rows.last().map(|r| r.seq).unwrap_or_else(|| q.after_seq.unwrap_or(0));

    let reply_ids: Vec<String> = rows.iter().filter_map(|r| r.reply_to.clone()).collect();
    let replies = load_reply_snippets(&state.pool, &reply_ids).await?;
    let msg_ids: Vec<String> = rows.iter().map(|r| r.id.clone()).collect();
    let mut reactions_map = load_reactions(&state.pool, &msg_ids, &auth.principal_id).await?;

    // 作者改名后历史消息也要展示新名：批量取 principals 的实时 name 覆盖快照
    let author_ids: Vec<String> = rows
        .iter()
        .filter(|r| r.author_id != "system" && r.author_typ.as_deref() != Some("system"))
        .map(|r| r.author_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let live_names = load_author_names(&state.pool, &author_ids).await?;

    let messages: Vec<MessageDto> = rows
        .into_iter()
        .map(|mut r| {
            if let Some(name) = live_names.get(&r.author_id) {
                r.author_name = Some(name.clone());
            }
            let snippet = r
                .reply_to
                .as_deref()
                .and_then(|id| replies.get(id).cloned());
            let reactions = reactions_map.remove(&r.id).unwrap_or_default();
            to_message_dto(r, snippet, reactions)
        })
        .collect();

    Ok(Json(serde_json::json!({
        "messages": messages,
        "next_after_seq": next_after_seq,
        "has_more": has_more,
    })))
}

#[derive(Deserialize)]
pub struct MarkReadReq {
    pub seq: i64,
}

pub async fn mark_read(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<MarkReadReq>,
) -> Result<axum::http::StatusCode> {
    access::active_membership(&state.pool, &gid, &auth.principal_id).await?;
    sqlx::query(
        "UPDATE group_members SET last_read_seq = GREATEST(last_read_seq, ?) WHERE group_id = ? AND principal_id = ?",
    )
    .bind(req.seq)
    .bind(&gid)
    .bind(&auth.principal_id)
    .execute(&state.pool)
    .await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// Wake every active agent/service member's /v1/me/groups long-poll waiter.
/// Queries group_members for non-human principals and notifies them via
/// AgentNotifiers. Best-effort: failures are silently ignored.
async fn notify_agent_members(state: &AppState, group_id: &str) {
    let agent_ids: Vec<String> = match sqlx::query_scalar(
        "SELECT principal_id FROM group_members WHERE group_id = ? AND state = 'active' AND principal_id NOT LIKE 'hum_%'",
    )
    .bind(group_id)
    .fetch_all(&state.pool)
    .await
    {
        Ok(ids) => ids,
        Err(_) => return,
    };
    for id in &agent_ids {
        state.agent_notifiers.notify_agent(id).await;
    }
}
