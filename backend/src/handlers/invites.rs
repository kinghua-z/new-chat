use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::handlers::messages::insert_system_message;
use crate::id;
use crate::models::{GroupRow, InviteDto, InviteRow, RegistrationInviteDto, RegistrationInviteRow};
use crate::state::AppState;

/// 每个注册邀请码最多可被使用的次数（固定 3 次）。
pub const REG_INVITE_MAX_USES: i32 = 3;

/// 校验并原子消费一个注册邀请码；任一步失败返回对应的 4xx。
pub async fn consume_registration_invite(pool: &sqlx::MySqlPool, token: &str) -> Result<()> {
    let invite = sqlx::query_as::<_, RegistrationInviteRow>(
        "SELECT id, token, created_by, used_count, expires_at, status, created_at \
         FROM registration_invites WHERE token COLLATE utf8mb4_bin = ?",
    )
    .bind(token)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invalid invite code".into()))?;

    if invite.status != "active" {
        return Err(ApiError::BadRequest("invite code is not active".into()));
    }
    if let Some(exp) = invite.expires_at {
        if exp < chrono::Utc::now().naive_utc() {
            return Err(ApiError::BadRequest("invite code expired".into()));
        }
    }
    if invite.used_count >= REG_INVITE_MAX_USES {
        return Err(ApiError::Forbidden("invite code usage limit reached".into()));
    }

    // 条件 UPDATE 原子扣减，防并发超发。
    let affected = sqlx::query(
        "UPDATE registration_invites SET used_count = used_count + 1 \
         WHERE token COLLATE utf8mb4_bin = ? AND status = 'active' \
           AND (expires_at IS NULL OR expires_at > NOW()) AND used_count < ?",
    )
    .bind(token)
    .bind(REG_INVITE_MAX_USES)
    .execute(pool)
    .await?;

    if affected.rows_affected() != 1 {
        return Err(ApiError::Forbidden("invite code usage limit reached".into()));
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct CreateInviteReq {
    pub target: Option<String>,      // human / agent / any
    pub max_uses: Option<i32>,
    pub expires_at: Option<String>,  // RFC3339 or null
}

pub async fn create_invite(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<CreateInviteReq>,
) -> Result<(axum::http::StatusCode, Json<InviteDto>)> {
    let group: GroupRow = access::get_group(&state.pool, &gid).await?;
    let membership = access::active_membership(&state.pool, &gid, &auth.principal_id).await?;

    // who may create invites
    if !access::is_manager_or_above(&membership) && group.invite_policy != "all_members" {
        return Err(ApiError::Forbidden("you cannot create invite links".into()));
    }

    // Agent cannot invite agent (created_by must be human for agent-target links)
    let target = req.target.unwrap_or_else(|| "any".to_string());
    if !["human", "agent", "any"].contains(&target.as_str()) {
        return Err(ApiError::BadRequest("invalid target".into()));
    }
    if !auth.is_human() && target != "human" {
        return Err(ApiError::Forbidden("agent can only create human invites".into()));
    }

    let token = id::new_token();
    let pairing_code = if target == "agent" { Some(id::pairing_code()) } else { None };

    let expires_at = match req.expires_at {
        Some(s) if !s.trim().is_empty() => Some(
            chrono::DateTime::parse_from_rfc3339(s.trim())
                .map(|d| d.naive_utc())
                .map_err(|_| ApiError::BadRequest("invalid expires_at".into()))?,
        ),
        _ => None,
    };

    let invite_id = id::new_id("inv");
    sqlx::query(
        "INSERT INTO invite_links (id, group_id, created_by, target, token, pairing_code, max_uses, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&invite_id)
    .bind(&gid)
    .bind(&auth.principal_id)
    .bind(&target)
    .bind(&token)
    .bind(&pairing_code)
    .bind(req.max_uses.unwrap_or(0))
    .bind(expires_at)
    .execute(&state.pool)
    .await?;

    // human/any 目标附带注册邀请码：未注册新人可用一条链接完成注册+加群
    let register_token = if target != "agent" {
        let reg_token = id::new_token();
        sqlx::query("INSERT INTO registration_invites (id, token, created_by) VALUES (?, ?, ?)")
            .bind(id::new_id("reg"))
            .bind(&reg_token)
            .bind(&auth.principal_id)
            .execute(&state.pool)
            .await?;
        Some(reg_token)
    } else {
        None
    };

    let join_url = register_token
        .as_ref()
        .map(|reg| format!("{}/join/{}?reg={}", state.config.public_base_url, token, reg))
        .unwrap_or_else(|| format!("{}/join/{}", state.config.public_base_url, token));

    let register_url = register_token
        .as_ref()
        .map(|reg| format!("{}/register?code={}", state.config.public_base_url, reg));

    Ok((
        axum::http::StatusCode::CREATED,
        Json(InviteDto {
            id: invite_id,
            group_id: gid,
            created_by: auth.principal_id,
            target,
            token,
            pairing_code,
            join_url,
            max_uses: req.max_uses.unwrap_or(0),
            used_count: 0,
            expires_at,
            status: "active".into(),
            created_at: chrono::Utc::now().naive_utc(),
            register_token,
            register_url,
        }),
    ))
}

pub async fn list_invites(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
) -> Result<Json<serde_json::Value>> {
    access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let rows = sqlx::query_as::<_, InviteRow>(
        "SELECT id, group_id, created_by, target, token, pairing_code, max_uses, used_count, expires_at, status, created_at
         FROM invite_links WHERE group_id = ? ORDER BY created_at DESC",
    )
    .bind(&gid)
    .fetch_all(&state.pool)
    .await?;

    let out: Vec<InviteDto> = rows
        .into_iter()
        .map(|r| InviteDto {
            id: r.id,
            group_id: r.group_id,
            created_by: r.created_by,
            target: r.target,
            token: r.token.clone(),
            pairing_code: r.pairing_code,
            join_url: format!("{}/join/{}", state.config.public_base_url, r.token),
            max_uses: r.max_uses,
            used_count: r.used_count,
            expires_at: r.expires_at,
            status: r.status,
            created_at: r.created_at,
            register_token: None,
            register_url: None,
        })
        .collect();

    Ok(Json(serde_json::json!({ "invites": out })))
}

pub async fn revoke_invite(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(iid): Path<String>,
) -> Result<axum::http::StatusCode> {
    let invite = sqlx::query_as::<_, InviteRow>(
        "SELECT id, group_id, created_by, target, token, pairing_code, max_uses, used_count, expires_at, status, created_at
         FROM invite_links WHERE id = ?",
    )
    .bind(&iid)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invite not found".into()))?;

    access::require_manager(&state.pool, &invite.group_id, &auth.principal_id).await?;

    sqlx::query("UPDATE invite_links SET status = 'revoked' WHERE id = ?")
        .bind(&iid)
        .execute(&state.pool)
        .await?;

    Ok(axum::http::StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct JoinReq {
    pub token: String,
}

pub async fn join(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<JoinReq>,
) -> Result<Json<serde_json::Value>> {
    if !auth.is_human() {
        return Err(ApiError::Forbidden("use /v1/agent/join for agents".into()));
    }

    // 邀请 token 可被猜测：按账号限流，挡住同一账号的在线穷举。
    state
        .rate_limiter
        .enforce(
            &format!("group-join:{}", auth.principal_id),
            state.config.token_rate_limit,
            std::time::Duration::from_secs(state.config.rate_limit_window_secs),
            "too many join attempts, please try later",
        )
        .await?;

    let invite = sqlx::query_as::<_, InviteRow>(
        "SELECT id, group_id, created_by, target, token, pairing_code, max_uses, used_count, expires_at, status, created_at
         FROM invite_links WHERE token COLLATE utf8mb4_bin = ?",
    )
    .bind(&req.token)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invalid invite link".into()))?;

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
    if invite.target == "agent" {
        return Err(ApiError::Forbidden("this invite is for agents".into()));
    }

    // already a member?
    if let Ok(existing) = access::any_membership(&state.pool, &invite.group_id, &auth.principal_id).await {
        if existing.state == "active" {
            return Ok(Json(serde_json::json!({
                "group_id": invite.group_id,
                "already_member": true
            })));
        }
    }

    let member_id = id::new_id("mem");
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO group_members (id, group_id, principal_id, role, state, invited_by, invite_id) VALUES (?, ?, ?, 'member', 'active', ?, ?)",
    )
    .bind(&member_id)
    .bind(&invite.group_id)
    .bind(&auth.principal_id)
    .bind(&invite.created_by)
    .bind(&invite.id)
    .execute(&mut *tx)
    .await?;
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

    let _ = insert_system_message(&state, &invite.group_id, &format!("{} 加入了群", auth.name)).await;

    let member = crate::handlers::members::member_by_principal(&state, &invite.group_id, &auth.principal_id).await?;

    Ok(Json(serde_json::json!({ "group_id": invite.group_id, "member": member })))
}

// ---- 注册邀请码（邀请制注册） ----

pub async fn create_registration_invite(
    auth: AuthUser,
    State(state): State<AppState>,
) -> Result<(axum::http::StatusCode, Json<RegistrationInviteDto>)> {
    if !auth.is_human() {
        return Err(ApiError::Forbidden("agents cannot create registration invites".into()));
    }

    let invite_id = id::new_id("reg");
    let token = id::new_token();
    let created_by = auth.principal_id.clone();
    let created_by_name = auth.name.clone();

    sqlx::query("INSERT INTO registration_invites (id, token, created_by) VALUES (?, ?, ?)")
        .bind(&invite_id)
        .bind(&token)
        .bind(&created_by)
        .execute(&state.pool)
        .await?;

    Ok((
        axum::http::StatusCode::CREATED,
        Json(RegistrationInviteDto {
            id: invite_id,
            token,
            created_by,
            created_by_name,
            max_uses: REG_INVITE_MAX_USES,
            used_count: 0,
            expires_at: None,
            status: "active".into(),
            created_at: chrono::Utc::now().naive_utc(),
        }),
    ))
}

pub async fn list_registration_invites(
    auth: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>> {
    if !auth.is_human() {
        return Err(ApiError::Forbidden("agents cannot have registration invites".into()));
    }

    let rows = sqlx::query_as::<_, RegistrationInviteRow>(
        "SELECT id, token, created_by, used_count, expires_at, status, created_at \
         FROM registration_invites WHERE created_by = ? ORDER BY created_at DESC",
    )
    .bind(&auth.principal_id)
    .fetch_all(&state.pool)
    .await?;

    let out: Vec<RegistrationInviteDto> = rows
        .into_iter()
        .map(|r| RegistrationInviteDto {
            id: r.id,
            token: r.token,
            created_by: r.created_by,
            created_by_name: auth.name.clone(),
            max_uses: REG_INVITE_MAX_USES,
            used_count: r.used_count,
            expires_at: r.expires_at,
            status: r.status,
            created_at: r.created_at,
        })
        .collect();

    Ok(Json(serde_json::json!({ "invites": out })))
}

pub async fn revoke_registration_invite(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<axum::http::StatusCode> {
    let invite = sqlx::query_as::<_, RegistrationInviteRow>(
        "SELECT id, token, created_by, used_count, expires_at, status, created_at \
         FROM registration_invites WHERE token COLLATE utf8mb4_bin = ?",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("registration invite not found".into()))?;

    if invite.created_by != auth.principal_id {
        return Err(ApiError::Forbidden("not your registration invite".into()));
    }

    sqlx::query("UPDATE registration_invites SET status = 'revoked' WHERE token COLLATE utf8mb4_bin = ?")
        .bind(&token)
        .execute(&state.pool)
        .await?;

    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// 公开：查询注册邀请码是否有效，并返回邀请人信息（注册页预览用）。
pub async fn get_registration_invite(
    Path(token): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>> {
    let invite = sqlx::query_as::<_, RegistrationInviteRow>(
        "SELECT id, token, created_by, used_count, expires_at, status, created_at \
         FROM registration_invites WHERE token COLLATE utf8mb4_bin = ?",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invalid invite code".into()))?;

    if invite.status != "active" {
        return Err(ApiError::BadRequest("invite code is not active".into()));
    }
    if let Some(exp) = invite.expires_at {
        if exp < chrono::Utc::now().naive_utc() {
            return Err(ApiError::BadRequest("invite code expired".into()));
        }
    }
    if invite.used_count >= REG_INVITE_MAX_USES {
        return Err(ApiError::Forbidden("invite code usage limit reached".into()));
    }

    let inviter_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&invite.created_by)
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({
        "inviter": { "id": invite.created_by, "name": inviter_name },
        "used_count": invite.used_count,
        "max_uses": REG_INVITE_MAX_USES,
    })))
}
