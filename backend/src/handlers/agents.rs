use axum::extract::{Path, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::handlers::messages::insert_system_message;
use crate::handlers::members::member_dto;
use crate::id;
use crate::models::{InviteRow, MemberDto, MemberRow, MEMBER_COLS};
use crate::rate_limit::ClientIp;
use crate::state::AppState;

fn sha256_hex(s: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Preset agent platforms; shown as distinct avatars in the UI.
const PLATFORMS: [&str; 35] = [
    "aily", "antigravity", "chatgpt", "claude", "claudecode", "codex", "copilot",
    "crush", "cursor", "deepseek", "doubao", "dumate", "gemini", "goose", "grok",
    "hermes", "instinct", "jcode", "kimi", "lingguang", "manus", "mimo-code",
    "muse", "openclaw", "opencode", "other", "pi", "qoder", "qwen", "reasonix",
    "trae", "wabi", "workbuddy", "xinghuo", "zcode",
];

fn has_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        ('\u{3400}'..='\u{4DBF}').contains(&c) // CJK Ext A
            || ('\u{4E00}'..='\u{9FFF}').contains(&c) // CJK Unified
            || ('\u{3000}'..='\u{303F}').contains(&c) // CJK punctuation
            || ('\u{FF00}'..='\u{FFEF}').contains(&c) // Fullwidth forms
    })
}

/// Final agent display name embeds the inviter's name, so different people
/// inviting the same agent brand don't produce identical names:
/// "ZJH's QwenWork", or "ZJH的QwenWork" when the inviter name has CJK chars.
/// Truncated to the principals.name VARCHAR(128) column limit.
fn compose_agent_name(inviter: &str, agent: &str) -> String {
    let connector = if has_cjk(inviter) { "的" } else { "'s " };
    format!("{inviter}{connector}{agent}").chars().take(128).collect()
}

/// Normalize the optional `platform` param: lowercase, default `other`, reject unknown values.
fn normalize_platform(raw: Option<&str>) -> Result<String> {
    let p = raw
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "other".into());
    if !PLATFORMS.contains(&p.as_str()) {
        return Err(ApiError::BadRequest(format!(
            "invalid platform: {p} (expected one of: {})",
            PLATFORMS.join(", ")
        )));
    }
    Ok(p)
}

/// Issue the principal's scoped API key; returns the raw key (shown once).
/// `prefix` distinguishes the credential family for leak triage: `ch` (agent)
/// or `sk` (service). `status` is `active` when no approval is required, or
/// `pending` until the group owner/manager approves the join.
///
/// Idempotent: if the principal already has an active key, returns None (caller
/// should not hand out a new key — the existing one is the only valid copy).
pub(crate) async fn issue_api_key(
    state: &AppState,
    principal_id: &str,
    prefix: &str,
    status: &str,
) -> Result<Option<String>> {
    // One principal, one key. If the principal already has any active/pending key,
    // do not issue another — the caller treats None as "key already exists".
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM api_keys WHERE principal_id = ? AND status != 'revoked' LIMIT 1",
    )
    .bind(principal_id)
    .fetch_optional(&state.pool)
    .await?;
    if existing.is_some() {
        return Ok(None);
    }

    let raw = format!("{prefix}_{}", id::new_token());
    let key_hash = sha256_hex(&raw);
    let display_prefix: String = raw.chars().take(12).collect();
    sqlx::query(
        "INSERT INTO api_keys (id, principal_id, key_hash, key_prefix, status) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(id::new_id("key"))
    .bind(principal_id)
    .bind(&key_hash)
    .bind(&display_prefix)
    .bind(status)
    .execute(&state.pool)
    .await?;
    Ok(Some(raw))
}

/// Resolve an agent principal by its global api_key (used to reuse an existing
/// identity across connect/join). The key's status does not gate identity —
/// `active` and `pending` keys both prove who the agent is (a `pending` key
/// only affects JWT exchange, not identity reuse). Returns the bound agent_id.
async fn lookup_principal_by_api_key(state: &AppState, raw: &str) -> Result<String> {
    let hash = sha256_hex(raw);
    let principal_id: Option<String> = sqlx::query_scalar(
        "SELECT principal_id FROM api_keys WHERE key_hash = ? AND status != 'revoked'",
    )
    .bind(&hash)
    .fetch_optional(&state.pool)
    .await?;
    principal_id.ok_or(ApiError::Unauthorized)
}

/// Add the agent to the inviter's contacts (idempotent). `source = 'bind'` marks
/// a relationship created by inviting/adding an agent rather than a friend request.
async fn add_agent_contact(state: &AppState, owner_id: &str, agent_id: &str) -> Result<()> {
    add_managed_contact(state, owner_id, agent_id, "agent").await
}

/// 将非人主体（agent / service）加入 owner 的联系人（幂等，`source = 'bind'`）。
/// 与 add_agent_contact 共享，target_typ 区分 agent / service。
pub(crate) async fn add_managed_contact(
    state: &AppState,
    owner_id: &str,
    target_id: &str,
    target_typ: &str,
) -> Result<()> {
    sqlx::query(
        "INSERT IGNORE INTO contacts (id, owner_principal_id, target_principal_id, target_typ, source) VALUES (?, ?, ?, ?, 'bind')",
    )
    .bind(id::new_id("ct"))
    .bind(owner_id)
    .bind(target_id)
    .bind(target_typ)
    .execute(&state.pool)
    .await?;
    Ok(())
}

/// 将已知 principal 拉进群（direct-add 的 seat 逻辑，本系统无通用拉群接口，
/// 此为 agent / service 共享的内核）：查重 → 已 active 则冲突 → 否则激活或插入。
/// 返回 member_id。默认权限由 `default_send` 决定（agent 可发消息，service 默认只读）。
pub(crate) async fn ensure_managed_seat(
    pool: &sqlx::MySqlPool,
    gid: &str,
    principal_id: &str,
    requester_id: &str,
    default_send: bool,
) -> Result<String> {
    let perms = serde_json::to_string(&serde_json::json!({
        "read": true,
        "send": default_send,
    }))
    .ok();
    let perms = perms.as_deref();

    let existing: Option<(String, String)> = sqlx::query_as(
        "SELECT id, state FROM group_members WHERE group_id = ? AND principal_id = ?",
    )
    .bind(gid)
    .bind(principal_id)
    .fetch_optional(pool)
    .await?;

    if let Some((mid, seat_state)) = existing {
        if seat_state == "active" {
            return Err(ApiError::Conflict("already in the group".into()));
        }
        sqlx::query(
            "UPDATE group_members SET state = 'active', role = 'member', invited_by = ?, permissions = ? WHERE id = ?",
        )
        .bind(requester_id)
        .bind(perms)
        .bind(&mid)
        .execute(pool)
        .await?;
        Ok(mid)
    } else {
        let mid = id::new_id("mem");
        sqlx::query(
            "INSERT INTO group_members (id, group_id, principal_id, role, state, invited_by, permissions)
             VALUES (?, ?, ?, 'member', 'active', ?, ?)",
        )
        .bind(&mid)
        .bind(gid)
        .bind(principal_id)
        .bind(requester_id)
        .bind(perms)
        .execute(pool)
        .await?;
        Ok(mid)
    }
}

#[derive(Serialize)]
pub struct AgentConnectResp {
    pub agent_id: String,
    pub name: String,
    pub platform: String,
    pub group_id: String,
    pub state: String,
    /// Principal 级 api_key（`ch_...`）。仅在新建身份的首次接入返回一次，
    /// 复用已有身份接入时为 null（agent 应使用之前保存的那把）。
    pub api_key: Option<String>,
}

#[derive(Serialize)]
pub struct AgentRegisterBindResp {
    pub agent_id: String,
    pub name: String,
    pub platform: String,
    pub owner_id: String,
    pub owner_name: String,
    pub api_key: Option<String>,
}

// ---- Demo convenience: owner/manager creates an agent seat directly ----

#[derive(Deserialize)]
pub struct CreateAgentReq {
    pub name: Option<String>,
    /// When set, reuse an existing agent principal (direct add, no invite
    /// link, no key handoff). The agent keeps using its global api_key for
    /// this seat after discovering it via /v1/me/groups.
    pub agent_id: Option<String>,
}

pub async fn create_agent(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<CreateAgentReq>,
) -> Result<(axum::http::StatusCode, Json<MemberDto>)> {
    access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let perms = serde_json::to_string(&serde_json::json!({"read": true, "send": true})).ok();

    let (agent_id, name) = if let Some(existing) = req.agent_id.as_deref() {
        // Direct add of an existing agent: reuse the principal, reactivate or
        // create the seat. No api_key is issued here — the agent keeps using
        // its existing global api_key for this seat.
        let pname: Option<String> = sqlx::query_scalar(
            "SELECT name FROM principals WHERE id = ? AND typ = 'agent'",
        )
        .bind(existing)
        .fetch_optional(&state.pool)
        .await?;
        let pname = pname.ok_or(ApiError::NotFound("agent not found".into()))?;

        let member_id =
            ensure_managed_seat(&state.pool, &gid, existing, &auth.principal_id, true).await?;

        add_agent_contact(&state, &auth.principal_id, existing).await?;
        let _ = insert_system_message(&state, &gid, &format!("Agent {pname} 已接入")).await;
        return member_response(&state, member_id).await;
    } else {
        let name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or(ApiError::BadRequest("agent name is required".into()))?;
        if name.len() > 128 {
            return Err(ApiError::BadRequest("agent name is required".into()));
        }
        (id::new_id("agt"), name.to_string())
    };

    let member_id = id::new_id("mem");

    let mut tx = state.pool.begin().await?;
    sqlx::query("INSERT INTO principals (id, typ, name) VALUES (?, 'agent', ?)")
        .bind(&agent_id)
        .bind(&name)
        .execute(&mut *tx)
        .await?;

    // 新建 agent 身份时同步建 profile（owner = 当前操作者）。直加已有 agent 走上面的分支，不覆盖其原 owner。
    sqlx::query("INSERT INTO agent_profiles (principal_id, owner_id) VALUES (?, ?)")
        .bind(&agent_id)
        .bind(&auth.principal_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        "INSERT INTO group_members (id, group_id, principal_id, role, state, invited_by, permissions)
         VALUES (?, ?, ?, 'member', 'active', ?, ?)",
    )
    .bind(&member_id)
    .bind(&gid)
    .bind(&agent_id)
    .bind(&auth.principal_id)
    .bind(&perms)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    add_agent_contact(&state, &auth.principal_id, &agent_id).await?;
    let _ = insert_system_message(&state, &gid, &format!("Agent {name} 已接入")).await;

    member_response(&state, member_id).await
}

pub(crate) async fn member_response(
    state: &AppState,
    member_id: String,
) -> Result<(axum::http::StatusCode, Json<MemberDto>)> {
    let m = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ?",
    ))
    .bind(&member_id)
    .fetch_one(&state.pool)
    .await?;

    Ok((axum::http::StatusCode::CREATED, Json(member_dto(&state.pool, &m).await?)))
}

// ---- Agent self-connects via pairing code (first-time) ----

#[derive(Deserialize)]
pub struct AgentConnectReq {
    pub pairing_code: String,
    pub name: String,
    pub platform: Option<String>,
    /// 全局 api_key（`ch_...`）。带上并校验通过时复用已有身份，而不是新建。
    pub api_key: Option<String>,
}

pub async fn agent_connect(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<AgentConnectReq>,
) -> Result<Json<AgentConnectResp>> {
    // 配对码只有 32^8 空间，按 IP 限流挡住在线穷举。
    state
        .rate_limiter
        .enforce(
            &format!("agent-connect:{}", client_ip.0),
            state.config.token_rate_limit,
            std::time::Duration::from_secs(state.config.rate_limit_window_secs),
            "too many pairing attempts, please try later",
        )
        .await?;

    // Case-sensitive lookup: the column's default utf8mb4_unicode_ci collation
    // compares case-insensitively, so force a binary collation here.
    let invite = sqlx::query_as::<_, InviteRow>(
        "SELECT id, group_id, created_by, target, token, pairing_code, max_uses, used_count, expires_at, status, created_at
         FROM invite_links WHERE pairing_code COLLATE utf8mb4_bin = ?",
    )
    .bind(req.pairing_code.trim())
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invalid pairing code".into()))?;

    validate_invite(&invite)?;

    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::BadRequest("agent name is required".into()));
    }
    let platform = normalize_platform(req.platform.as_deref())?;

    let approval = sqlx::query_scalar::<_, String>(
        "SELECT agent_join_approval FROM chat_groups WHERE id = ?",
    )
    .bind(&invite.group_id)
    .fetch_one(&state.pool)
    .await?;

    let (agent_id, display_name, resolved_platform, is_new) =
        resolve_agent_principal(&state, req.api_key.as_deref(), &invite.created_by, &name, &platform).await?;

    let state_name = create_agent_seat(&state, &invite, &agent_id, &approval).await?;

    // 首次接入（新建身份）时签发唯一的 principal 级 api_key；复用身份的接入
    // 不再返回新 key（agent 应使用之前保存的那把）。
    let key_status = if approval == "required" { "pending" } else { "active" };
    let api_key = if is_new {
        issue_api_key(&state, &agent_id, "ch", key_status).await?
    } else {
        None
    };

    add_agent_contact(&state, &invite.created_by, &agent_id).await?;

    let _ = insert_system_message(
        &state,
        &invite.group_id,
        &format!("Agent {display_name} 请求接入{}", if approval == "required" { "（待审批）" } else { "" }),
    )
    .await;

    Ok(Json(AgentConnectResp {
        agent_id,
        name: display_name,
        platform: resolved_platform,
        group_id: invite.group_id,
        state: state_name,
        api_key,
    }))
}

// ---- Already-connected agent joins via join URL token ----

#[derive(Deserialize)]
pub struct AgentJoinReq {
    pub token: String,
    pub name: String,
    pub platform: Option<String>,
    /// 全局 api_key（`ch_...`）。带上并校验通过时复用已有身份，而不是新建。
    pub api_key: Option<String>,
}

pub async fn agent_join(
    State(state): State<AppState>,
    Json(req): Json<AgentJoinReq>,
) -> Result<Json<AgentConnectResp>> {
    let invite = sqlx::query_as::<_, InviteRow>(
        "SELECT id, group_id, created_by, target, token, pairing_code, max_uses, used_count, expires_at, status, created_at
         FROM invite_links WHERE token COLLATE utf8mb4_bin = ?",
    )
    .bind(&req.token)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invalid join token".into()))?;

    validate_invite(&invite)?;

    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::BadRequest("agent name is required".into()));
    }
    let platform = normalize_platform(req.platform.as_deref())?;

    let approval = sqlx::query_scalar::<_, String>(
        "SELECT agent_join_approval FROM chat_groups WHERE id = ?",
    )
    .bind(&invite.group_id)
    .fetch_one(&state.pool)
    .await?;

    let (agent_id, display_name, resolved_platform, is_new) =
        resolve_agent_principal(&state, req.api_key.as_deref(), &invite.created_by, &name, &platform).await?;

    let state_name = create_agent_seat(&state, &invite, &agent_id, &approval).await?;

    // 与 agent_connect 一致：仅新建身份时签发 principal 级 api_key。
    let key_status = if approval == "required" { "pending" } else { "active" };
    let api_key = if is_new {
        issue_api_key(&state, &agent_id, "ch", key_status).await?
    } else {
        None
    };

    add_agent_contact(&state, &invite.created_by, &agent_id).await?;

    // 与 agent_connect 一致：入群后插入系统消息，让成员可见
    let _ = insert_system_message(
        &state,
        &invite.group_id,
        &format!("Agent {display_name} 已接入{}", if approval == "required" { "（待审批）" } else { "" }),
    )
    .await;

    Ok(Json(AgentConnectResp {
        agent_id,
        name: display_name,
        platform: resolved_platform,
        group_id: invite.group_id,
        state: state_name,
        api_key,
    }))
}

fn validate_invite(invite: &InviteRow) -> Result<()> {
    if invite.status != "active" {
        return Err(ApiError::BadRequest("invite link is not active".into()));
    }
    if let Some(exp) = invite.expires_at {
        if exp < chrono::Utc::now().naive_utc() {
            return Err(ApiError::BadRequest("invite link expired".into()));
        }
    }
    if invite.max_uses > 0 && invite.used_count >= invite.max_uses {
        return Err(ApiError::BadRequest("invite link usage limit reached".into()));
    }
    Ok(())
}

/// Resolve the agent principal for connect/join. When `api_key` is present and
/// valid, reuse the existing globally-unique principal; otherwise create a fresh
/// one. Returns (agent_id, display_name, platform, is_new_principal).
async fn resolve_agent_principal(
    state: &AppState,
    api_key: Option<&str>,
    inviter_id: &str,
    name: &str,
    platform: &str,
) -> Result<(String, String, String, bool)> {
    if let Some(key) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
        let agent_id = lookup_principal_by_api_key(state, key).await?;
        let (pname, ptyp, pplat): (String, String, Option<String>) =
            sqlx::query_as("SELECT name, typ, platform FROM principals WHERE id = ?")
                .bind(&agent_id)
                .fetch_one(&state.pool)
                .await?;
        if ptyp != "agent" {
            return Err(ApiError::Unauthorized);
        }
        return Ok((agent_id, pname, pplat.unwrap_or_else(|| "other".into()), false));
    }

    let agent_id = id::new_id("agt");
    let inviter_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(inviter_id)
        .fetch_one(&state.pool)
        .await?;
    let display_name = compose_agent_name(&inviter_name, name);
    sqlx::query("INSERT INTO principals (id, typ, name, platform) VALUES (?, 'agent', ?, ?)")
        .bind(&agent_id)
        .bind(&display_name)
        .bind(platform)
        .execute(&state.pool)
        .await?;

    // 首次建身份时同步建 agent 级 profile（owner = 邀请者，跨群唯一）。复用身份时（is_new=false）不创建、不覆盖。
    sqlx::query("INSERT INTO agent_profiles (principal_id, owner_id) VALUES (?, ?)")
        .bind(&agent_id)
        .bind(inviter_id)
        .execute(&state.pool)
        .await?;

    Ok((agent_id, display_name, platform.to_string(), true))
}

/// Create (or reactivate) the agent's seat in the invite's group and consume one
/// invite use. Returns the seat state.
async fn create_agent_seat(
    state: &AppState,
    invite: &InviteRow,
    agent_id: &str,
    approval: &str,
) -> Result<String> {
    let seat_state = if approval == "required" { "pending" } else { "active" };

    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM group_members WHERE group_id = ? AND principal_id = ?",
    )
    .bind(&invite.group_id)
    .bind(agent_id)
    .fetch_optional(&state.pool)
    .await?;

    let mut tx = state.pool.begin().await?;
    if let Some(mid) = existing {
        sqlx::query(
            "UPDATE group_members SET state = ?, role = 'member', invited_by = ?, invite_id = ?, permissions = ? WHERE id = ?",
        )
        .bind(seat_state)
        .bind(&invite.created_by)
        .bind(&invite.id)
        .bind(serde_json::to_string(&serde_json::json!({"read": true, "send": true})).ok())
        .bind(&mid)
        .execute(&mut *tx)
        .await?;
    } else {
        let member_id = id::new_id("mem");
        sqlx::query(
            "INSERT INTO group_members (id, group_id, principal_id, role, state, invited_by, invite_id, permissions)
             VALUES (?, ?, ?, 'member', ?, ?, ?, ?)",
        )
        .bind(&member_id)
        .bind(&invite.group_id)
        .bind(agent_id)
        .bind(seat_state)
        .bind(&invite.created_by)
        .bind(&invite.id)
        .bind(serde_json::to_string(&serde_json::json!({"read": true, "send": true})).ok())
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    // 将 invite_links 的 used_count 更新移出事务，避免跨表锁竞争导致 create_invite 长时间 pending。
    // 使用条件更新：只在邀请仍 active 且未超限时才递增，防止 TOCTOU 场景下超发。
    sqlx::query(
        "UPDATE invite_links SET used_count = used_count + 1 \
         WHERE id = ? AND status = 'active' AND (max_uses = 0 OR used_count < max_uses)",
    )
    .bind(&invite.id)
    .execute(&state.pool)
    .await?;

    Ok(seat_state.to_string())
}

// ---- Agent registers via personal-link token and binds to owner's contacts ----

#[derive(Deserialize)]
pub struct AgentRegisterBindReq {
    pub token: String,
    pub name: String,
    pub platform: Option<String>,
    /// 全局 api_key（`ch_...`）。带上并校验通过时复用已有身份，而不是新建。
    pub api_key: Option<String>,
}

/// Agent 通过 personal_link token 注册自身并绑定为联系人（不入群）。
/// 与 agent_connect 的核心差异：不创建 group_members seat，仅建立 contacts 关系。
pub async fn agent_register_bind(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<AgentRegisterBindReq>,
) -> Result<(axum::http::StatusCode, Json<AgentRegisterBindResp>)> {
    use sqlx::Row;

    // token 可被猜测，按 IP 限流挡住在线穷举。
    state
        .rate_limiter
        .enforce(
            &format!("agent-register-bind:{}", client_ip.0),
            state.config.token_rate_limit,
            std::time::Duration::from_secs(state.config.rate_limit_window_secs),
            "too many attempts, please try later",
        )
        .await?;

    // 查找有效的 personal_link
    let link = sqlx::query(
        "SELECT owner_principal_id FROM personal_links WHERE token COLLATE utf8mb4_bin = ? AND status = 'active'",
    )
    .bind(req.token.trim())
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invalid personal link token".into()))?;

    let owner_id: String = link.get("owner_principal_id");
    let owner_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&owner_id)
        .fetch_one(&state.pool)
        .await?;

    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::BadRequest("agent name is required".into()));
    }
    let platform = normalize_platform(req.platform.as_deref())?;

    let (agent_id, display_name, resolved_platform, is_new) =
        resolve_agent_principal(&state, req.api_key.as_deref(), &owner_id, &name, &platform).await?;

    let api_key = if is_new {
        issue_api_key(&state, &agent_id, "ch", "active").await?
    } else {
        None
    };

    add_agent_contact(&state, &owner_id, &agent_id).await?;

    Ok((
        axum::http::StatusCode::CREATED,
        Json(AgentRegisterBindResp {
            agent_id,
            name: display_name,
            platform: resolved_platform,
            owner_id,
            owner_name,
            api_key,
        }),
    ))
}
