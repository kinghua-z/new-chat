use axum::extract::State;
use axum::http::header::{self, HeaderMap, HeaderValue, SET_COOKIE};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::auth::jwt::{self, ACCESS_TTL_SECS, REFRESH_TTL_DAYS};
use crate::auth::password;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::id;
use crate::models::{InboxLastMessageDto, PrincipalRow, PRINCIPAL_COLS};
use crate::rate_limit::ClientIp;
use crate::state::AppState;

#[derive(Deserialize)]
pub struct RegisterReq {
    pub username: String,
    pub password: String,
    pub email: Option<String>,
    /// 邀请制注册时的邀请码（invite_only 模式下必填）。
    pub invite_code: Option<String>,
}

#[derive(Deserialize)]
pub struct LoginReq {
    pub username: String,
    pub password: String,
}

#[derive(Deserialize)]
pub struct AgentTokenReq {
    pub api_key: String,
}

#[derive(Serialize)]
pub struct PrincipalDto {
    pub id: String,
    pub name: String,
    pub typ: String,
}

#[derive(Serialize)]
pub struct TokenResp {
    pub access_token: String,
    pub token_type: String,
    pub expires_in: u64,
    pub principal: PrincipalDto,
}

fn sha256_hex(s: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    hex(&hasher.finalize())
}

/// 判断 sqlx 错误是否为唯一键冲突（MySQL 1062），用于把并发注册的兜底约束
/// 冲突映射为 409，避免依赖应用层 COUNT 判重带来的 TOCTOU 竞态。
fn is_unique_violation(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::Database(db) if db.is_unique_violation())
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// refresh token 的 httpOnly cookie 名。token 只在登录/注册/刷新时由服务端
/// 通过 `Set-Cookie` 下发，前端 JS 无法读取（防 XSS 窃取）。
const REFRESH_COOKIE: &str = "newchat_rt";
const REFRESH_MAX_AGE: i64 = REFRESH_TTL_DAYS * 24 * 3600;

fn build_cookie(name: &str, value: &str, max_age: i64, secure: bool) -> HeaderValue {
    let mut c = format!("{name}={value}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}");
    if secure {
        c.push_str("; Secure");
    }
    HeaderValue::from_str(&c).expect("valid cookie header")
}

fn read_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for pair in raw.split(';') {
        let pair = pair.trim();
        if let Some((k, v)) = pair.split_once('=') {
            if k == name {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// 判断是否需要在 cookie 上打 `Secure` 标记（生产 HTTPS 环境下启用）。
fn cookie_secure(state: &AppState) -> bool {
    state.config.public_base_url.starts_with("https://")
}

/// 把 JSON 响应包装为带 `Set-Cookie`（下发 refresh token）的响应。
fn json_with_refresh_cookie<T: Serialize>(body: T, refresh_raw: &str, secure: bool) -> Response {
    let mut resp = Json(body).into_response();
    resp.headers_mut().insert(
        SET_COOKIE,
        build_cookie(REFRESH_COOKIE, refresh_raw, REFRESH_MAX_AGE, secure),
    );
    resp
}

/// 清空 refresh cookie（Max-Age=0）并返回 204。
fn clear_refresh_cookie(secure: bool) -> Response {
    let mut resp = axum::http::StatusCode::NO_CONTENT.into_response();
    resp.headers_mut().insert(
        SET_COOKIE,
        build_cookie(REFRESH_COOKIE, "", 0, secure),
    );
    resp
}

async fn issue_token_pair(
    state: &AppState,
    principal_id: &str,
    typ: &str,
    name: &str,
) -> Result<(TokenResp, String)> {
    let access_token = jwt::issue_access_token(
        &state.config.jwt_secret,
        principal_id,
        typ,
    )?;

    let refresh_raw = id::new_token();
    let refresh_hash = sha256_hex(&refresh_raw);
    let expires_at = chrono::Utc::now().naive_utc() + chrono::Duration::days(REFRESH_TTL_DAYS);

    sqlx::query(
        "INSERT INTO refresh_tokens (id, principal_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
    )
    .bind(id::new_id("rt"))
    .bind(principal_id)
    .bind(&refresh_hash)
    .bind(expires_at)
    .execute(&state.pool)
    .await?;

    Ok((
        TokenResp {
            access_token,
            token_type: "bearer".into(),
            expires_in: ACCESS_TTL_SECS as u64,
            principal: PrincipalDto {
                id: principal_id.to_string(),
                name: name.to_string(),
                typ: typ.to_string(),
            },
        },
        refresh_raw,
    ))
}

pub async fn register(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<RegisterReq>,
) -> Result<Response> {
    let window = std::time::Duration::from_secs(state.config.rate_limit_window_secs);
    state
        .rate_limiter
        .enforce(
            &format!("register:{}", client_ip.0),
            state.config.register_rate_limit,
            window,
            "too many registrations, please try later",
        )
        .await?;

    let username = req.username.trim().to_string();
    if username.len() < 2 || username.len() > 64 {
        return Err(ApiError::BadRequest("username must be 2..64 chars".into()));
    }
    if req.password.len() < 6 {
        return Err(ApiError::BadRequest("password must be at least 6 chars".into()));
    }

    let exists = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM principals WHERE typ = 'human' AND name = ?",
    )
    .bind(&username)
    .fetch_one(&state.pool)
    .await?;

    if exists > 0 {
        return Err(ApiError::Conflict("username already taken".into()));
    }

    // 邀请制注册：校验并原子消费邀请码（放在用户名查重之后，避免查重失败浪费次数）
    if state.config.invite_only() {
        let code = req.invite_code.as_deref().map(str::trim).unwrap_or("");
        if code.is_empty() {
            return Err(ApiError::BadRequest("invite code required".into()));
        }
        crate::handlers::invites::consume_registration_invite(&state.pool, code).await?;
    }

    let principal_id = id::new_id("hum");
    let hash = password::hash_password(&req.password)?;

    sqlx::query(
        "INSERT INTO principals (id, typ, name, password_hash, email) VALUES (?, 'human', ?, ?, ?)",
    )
    .bind(&principal_id)
    .bind(&username)
    .bind(&hash)
    .bind(&req.email)
    .execute(&state.pool)
    .await
    .map_err(|e| {
        // 并发注册时 COUNT 判重会漏（TOCTOU），以数据库唯一约束为最终仲裁
        if is_unique_violation(&e) {
            ApiError::Conflict("username already taken".into())
        } else {
            ApiError::from(e)
        }
    })?;

    let (resp, refresh_raw) = issue_token_pair(&state, &principal_id, "human", &username).await?;
    Ok(json_with_refresh_cookie(resp, &refresh_raw, cookie_secure(&state)))
}

pub async fn login(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<LoginReq>,
) -> Result<Response> {
    let window = std::time::Duration::from_secs(state.config.rate_limit_window_secs);
    state
        .rate_limiter
        .enforce(
            &format!("login:{}", client_ip.0),
            state.config.login_rate_limit,
            window,
            "too many login attempts, please try later",
        )
        .await?;

    let principal = sqlx::query_as::<_, PrincipalRow>(&format!(
        "SELECT {PRINCIPAL_COLS} FROM principals WHERE typ = 'human' AND name = ?",
    ))
    .bind(&req.username)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::Unauthorized)?;

    let hash = principal
        .password_hash
        .as_deref()
        .ok_or(ApiError::Unauthorized)?;

    if !password::verify_password(&req.password, hash) {
        return Err(ApiError::Unauthorized);
    }

    let (resp, refresh_raw) = issue_token_pair(&state, &principal.id, "human", &principal.name).await?;
    Ok(json_with_refresh_cookie(resp, &refresh_raw, cookie_secure(&state)))
}

pub async fn refresh(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response> {
    let refresh_raw = read_cookie(&headers, REFRESH_COOKIE).ok_or(ApiError::Unauthorized)?;
    let hash = sha256_hex(&refresh_raw);

    let row = sqlx::query_as::<_, (String, chrono::NaiveDateTime, i8)>(
        "SELECT principal_id, expires_at, revoked FROM refresh_tokens WHERE token_hash = ?",
    )
    .bind(&hash)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(ApiError::Unauthorized)?;

    let (principal_id, expires_at, revoked) = row;
    if revoked != 0 || expires_at < chrono::Utc::now().naive_utc() {
        return Err(ApiError::Unauthorized);
    }

    let principal = sqlx::query_as::<_, PrincipalRow>(&format!(
        "SELECT {PRINCIPAL_COLS} FROM principals WHERE id = ?",
    ))
    .bind(&principal_id)
    .fetch_one(&state.pool)
    .await?;

    // rotate: revoke the used refresh token
    sqlx::query("UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?")
        .bind(&hash)
        .execute(&state.pool)
        .await?;

    let (resp, new_refresh_raw) =
        issue_token_pair(&state, &principal.id, &principal.typ, &principal.name).await?;
    Ok(json_with_refresh_cookie(resp, &new_refresh_raw, cookie_secure(&state)))
}

pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response> {
    // 幂等：即使 cookie 缺失也返回 204 并清空 cookie。
    if let Some(refresh_raw) = read_cookie(&headers, REFRESH_COOKIE) {
        let hash = sha256_hex(&refresh_raw);
        sqlx::query("UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?")
            .bind(&hash)
            .execute(&state.pool)
            .await?;
    }
    Ok(clear_refresh_cookie(cookie_secure(&state)))
}

pub async fn me(auth: AuthUser, State(state): State<AppState>) -> Result<Json<PrincipalDto>> {
    let principal = sqlx::query_as::<_, PrincipalRow>(&format!(
        "SELECT {PRINCIPAL_COLS} FROM principals WHERE id = ?",
    ))
    .bind(&auth.principal_id)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(PrincipalDto {
        id: principal.id,
        name: principal.name,
        typ: principal.typ,
    }))
}

#[derive(Deserialize)]
pub struct MyGroupsQuery {
    /// 席位状态过滤，逗号分隔。默认 "active"；传 "" 表示不过滤（含 pending/rejected 等）。
    /// agent 做"发现被直加的新群"时应传 "active,pending"。
    pub state: Option<String>,
    /// 是否聚合 messages 表给出 last_seq / unread_count。默认 true。
    /// 只关心"我在哪些群"时（daemon 同步席位）传 false，最轻。
    pub include_unread: Option<bool>,
    /// 是否返回每个群的 last_message 预览。默认 true；include_unread=false 时忽略。
    /// agent 做 inbox 扫描时传 false 可省去每群 1 次额外 SQL。
    pub include_preview: Option<bool>,
    /// Long-poll hold time in milliseconds. 0/absent = return immediately.
    /// Capped by config.max_hold_ms. Only effective when include_unread=true
    /// and the caller is non-human — waits until at least one group has
    /// agent_unread_count > 0 or the deadline is reached.
    pub hold_ms: Option<u64>,
}

/// Lightweight check: does any group have agent_unread_count > 0 for this
/// principal? Used by the long-poll loop to avoid re-running the full query
/// on every 5s tick when there's nothing new.
async fn has_agent_unread(
    pool: &sqlx::MySqlPool,
    principal_id: &str,
    states: &[String],
) -> Result<bool> {
    let mut sql = String::from(
        "SELECT 1 FROM group_members m
         JOIN chat_groups g ON g.id = m.group_id
         LEFT JOIN messages msg ON msg.group_id = m.group_id
         WHERE m.principal_id = ? AND g.status = 'active'
           AND msg.seq > m.last_read_seq
           AND msg.author_id <> ?
           AND msg.author_id <> 'system'",
    );
    if !states.is_empty() {
        let placeholders = states.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND m.state IN ({})", placeholders));
    }
    sql.push_str(" LIMIT 1");
    let mut query = sqlx::query_scalar::<_, i64>(&sql)
        .bind(principal_id)
        .bind(principal_id);
    for s in states {
        query = query.bind(s);
    }
    let count = query.fetch_optional(pool).await?;
    Ok(count.is_some())
}

pub async fn my_groups(
    auth: AuthUser,
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<MyGroupsQuery>,
) -> Result<Json<serde_json::Value>> {
    let include_unread = q.include_unread.unwrap_or(true);
    let include_preview = q.include_preview.unwrap_or(true) && include_unread;
    let is_non_human = auth.typ != "human";

    let states: Vec<String> = match q.state.as_deref() {
        None => vec!["active".to_string()],
        Some("") => vec![],
        Some(s) => s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect(),
    };

    let mut groups = do_my_groups(
        &state.pool,
        &auth.principal_id,
        &states,
        include_unread,
        include_preview,
        is_non_human,
    )
    .await?;

    // Long-poll for agent inbox
    let hold_ms = q.hold_ms.unwrap_or(0).min(state.config.max_hold_ms);
    if hold_ms > 0
        && is_non_human
        && include_unread
        && !groups.iter().any(|g| {
            g.get("agent_unread_count")
                .and_then(|v| v.as_i64())
                .unwrap_or(0) > 0
        })
    {
        let notifier = state.agent_notifiers.for_agent(&auth.principal_id).await;
        let notified = notifier.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(hold_ms);
        loop {
            let now = std::time::Instant::now();
            if now >= deadline {
                break;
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
            if has_agent_unread(&state.pool, &auth.principal_id, &states).await.unwrap_or(false) {
                break;
            }
        }
        // Re-query for up-to-date payload.
        groups = do_my_groups(
            &state.pool,
            &auth.principal_id,
            &states,
            include_unread,
            include_preview,
            is_non_human,
        )
        .await?;
    }

    Ok(Json(serde_json::json!({ "groups": groups })))
}

/// Execute the my_groups query and format the result. Extracted so the
/// long-poll loop can re-query without recursion.
async fn do_my_groups(
    pool: &sqlx::MySqlPool,
    principal_id: &str,
    states: &[String],
    include_unread: bool,
    include_preview: bool,
    is_non_human: bool,
) -> Result<Vec<serde_json::Value>> {

    #[derive(sqlx::FromRow)]
    struct Row {
        group_id: String,
        name: String,
        role: String,
        state: String,
        created_at: chrono::NaiveDateTime,
        last_read_seq: i64,
        last_seq: Option<i64>,
        unread_count: Option<i64>,
        agent_unread_count: Option<i64>,
    }

    // 构造 SQL：include_unread=false 时不 join messages，最快
    let mut sql = String::from(
        "SELECT m.group_id, g.name, m.role, m.state, m.created_at, m.last_read_seq",
    );
    if include_unread {
        sql.push_str(
            ", COALESCE(MAX(msg.seq), 0) AS last_seq, \
             CAST(COALESCE(SUM(msg.seq > m.last_read_seq), 0) AS SIGNED) AS unread_count",
        );
        // 非人类主体未读数：累计未读基础上排除自己发的和系统消息（其它 human/agent/service 都算需要关注的信息）
        if is_non_human {
            sql.push_str(
                ", CAST(COALESCE(SUM(msg.seq > m.last_read_seq AND msg.author_id <> m.principal_id AND msg.author_id <> 'system'), 0) AS SIGNED) AS agent_unread_count",
            );
        } else {
            sql.push_str(", NULL AS agent_unread_count");
        }
    } else {
        sql.push_str(", NULL AS last_seq, NULL AS unread_count, NULL AS agent_unread_count");
    }
    sql.push_str(" FROM group_members m JOIN chat_groups g ON g.id = m.group_id");
    if include_unread {
        sql.push_str(" LEFT JOIN messages msg ON msg.group_id = m.group_id");
    }
    sql.push_str(" WHERE m.principal_id = ? AND g.status = 'active'");
    if !states.is_empty() {
        let placeholders = states.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND m.state IN ({})", placeholders));
    }
    if include_unread {
        sql.push_str(" GROUP BY m.group_id, g.name, m.role, m.state, m.created_at, m.last_read_seq");
        if is_non_human {
            // 聚合里引用了 m.principal_id（排除自己发的），需纳入 GROUP BY
            sql.push_str(", m.principal_id");
        }
    }
    sql.push_str(" ORDER BY g.updated_at DESC");

    let mut query = sqlx::query_as::<_, Row>(&sql).bind(principal_id);
    for s in states {
        query = query.bind(s);
    }
    let members = query.fetch_all(pool).await?;

    let mut groups = Vec::with_capacity(members.len());
    for m in members {
        let last_seq = m.last_seq.unwrap_or(0);
        let unread_count = m.unread_count.unwrap_or(0);

        // 仅在需要预览时才查最新消息（agent 扫描场景可关闭，省去每群一次 SQL）
        let last_message = if include_preview {
            sqlx::query_as::<_, (String, Option<String>, String, String)>(
                "SELECT msg.author_id, COALESCE(p.name, msg.author_name), msg.content, msg.content_type
                 FROM messages msg LEFT JOIN principals p ON p.id = msg.author_id
                 WHERE msg.group_id = ? ORDER BY msg.seq DESC LIMIT 1",
            )
            .bind(&m.group_id)
            .fetch_optional(pool)
            .await?
            .map(|(author_id, author_name, content, content_type)| InboxLastMessageDto {
                author_id,
                author_name: author_name.unwrap_or_else(|| "unknown".into()),
                content: content.chars().take(100).collect(),
                content_type,
            })
        } else {
            None
        };

        let mut group = serde_json::json!({
            "group_id": m.group_id,
            "name": m.name,
            "my_role": m.role,
            "state": m.state,
            "created_at": m.created_at,
            "last_seq": last_seq,
            "last_read_seq": m.last_read_seq,
            "unread_count": unread_count,
            "last_message": last_message,
        });
        if is_non_human && include_unread {
            group["agent_unread_count"] = serde_json::json!(m.agent_unread_count.unwrap_or(0));
        }
        groups.push(group);
    }

    // 按最新消息排序（无消息的群排最后，保持原顺序）
    groups.sort_by(|a, b| {
        let a_seq = a["last_seq"].as_i64().unwrap_or(0);
        let b_seq = b["last_seq"].as_i64().unwrap_or(0);
        b_seq.cmp(&a_seq)
    });

    Ok(groups)
}

/// Exchange an agent's principal-scoped API key (`ch_...`) for a 24h principal
/// JWT. The JWT does NOT bind any group — authorization for group-level
/// endpoints is performed by `active_membership` checks against the
/// `group_members` table on each request.
pub async fn agent_token(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<AgentTokenReq>,
) -> Result<Json<serde_json::Value>> {
    // 用 IP 维度限流，阻止对 api_key 的在线爆破（成功换发后不额外放行）。
    state
        .rate_limiter
        .enforce(
            &format!("agent-token:{}", client_ip.0),
            state.config.token_rate_limit,
            std::time::Duration::from_secs(state.config.rate_limit_window_secs),
            "too many token exchanges, please try later",
        )
        .await?;

    let key_hash = sha256_hex(req.api_key.trim());

    let row = sqlx::query_as::<_, (String, String)>(
        "SELECT principal_id, status FROM api_keys WHERE key_hash = ?",
    )
    .bind(&key_hash)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(ApiError::Unauthorized)?;

    let (principal_id, status) = row;
    if status == "pending" {
        return Err(ApiError::PendingApproval);
    }
    if status != "active" {
        return Err(ApiError::Unauthorized);
    }

    let typ: String =
        sqlx::query_scalar("SELECT typ FROM principals WHERE id = ?")
            .bind(&principal_id)
            .fetch_one(&state.pool)
            .await?;

    // agent（ch_）与 service（sk_）凭证共用同一换发逻辑；JWT 的 typ 取主体真实类型。
    if typ != "agent" && typ != "service" {
        return Err(ApiError::Unauthorized);
    }

    // Non-human principals can read/write by default; per-group permission
    // switches are enforced at request time via `active_membership`.
    let access_token = jwt::issue_access_token(
        &state.config.jwt_secret,
        &principal_id,
        &typ,
    )?;

    sqlx::query("UPDATE api_keys SET last_used_at = NOW() WHERE key_hash = ?")
        .bind(&key_hash)
        .execute(&state.pool)
        .await?;

    let mut body = serde_json::json!({
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": ACCESS_TTL_SECS,
    });
    if typ == "agent" {
        body["agent_id"] = serde_json::json!(principal_id);
    } else {
        body["service_id"] = serde_json::json!(principal_id);
    }
    Ok(Json(body))
}
