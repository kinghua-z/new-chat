use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;

use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::id;
use crate::models::{ContactDto, ContactRow, FriendRequestDto, FriendRequestRow};
use crate::state::AppState;

pub async fn list_contacts(
    auth: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>> {
    #[derive(sqlx::FromRow)]
    struct Row {
        id: String,
        target_principal_id: String,
        target_typ: String,
        alias: Option<String>,
        note: Option<String>,
        source: String,
        added_at: chrono::NaiveDateTime,
        name: String,
        platform: Option<String>,
    }

    let rows = sqlx::query_as::<_, Row>(
        "SELECT c.id, c.target_principal_id, c.target_typ, c.alias, c.note, c.source, c.added_at, p.name, p.platform
         FROM contacts c JOIN principals p ON p.id = c.target_principal_id
         WHERE c.owner_principal_id = ? AND c.status = 'active'
         ORDER BY c.added_at DESC",
    )
    .bind(&auth.principal_id)
    .fetch_all(&state.pool)
    .await?;

    let contacts: Vec<ContactDto> = rows
        .into_iter()
        .map(|r| ContactDto {
            id: r.id,
            principal_id: r.target_principal_id,
            name: r.name,
            typ: r.target_typ,
            platform: r.platform,
            alias: r.alias,
            note: r.note,
            source: r.source,
            added_at: r.added_at,
        })
        .collect();

    Ok(Json(serde_json::json!({ "contacts": contacts })))
}

#[derive(Deserialize)]
pub struct SendFriendRequestReq {
    pub to_principal_id: String,
    pub note: Option<String>,
}

pub async fn send_friend_request(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<SendFriendRequestReq>,
) -> Result<(axum::http::StatusCode, Json<FriendRequestDto>)> {
    if !auth.is_human() {
        return Err(ApiError::Forbidden("agents cannot send friend requests".into()));
    }

    // 防好友请求轰炸：按发起人限流。
    state
        .rate_limiter
        .enforce(
            &format!("friend-request:{}", auth.principal_id),
            state.config.friend_request_rate_limit,
            std::time::Duration::from_secs(state.config.rate_limit_window_secs),
            "too many friend requests, please try later",
        )
        .await?;

    if req.to_principal_id == auth.principal_id {
        return Err(ApiError::BadRequest("cannot add yourself".into()));
    }

    // target must be a human
    let typ: String = sqlx::query_scalar("SELECT typ FROM principals WHERE id = ?")
        .bind(&req.to_principal_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::NotFound("user not found".into()))?;
    if typ != "human" {
        return Err(ApiError::BadRequest("can only add humans as friends".into()));
    }

    // already friends?
    let exists = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM contacts WHERE owner_principal_id = ? AND target_principal_id = ? AND status = 'active'",
    )
    .bind(&auth.principal_id)
    .bind(&req.to_principal_id)
    .fetch_one(&state.pool)
    .await?;
    if exists > 0 {
        return Err(ApiError::Conflict("already friends".into()));
    }

    let fr_id = id::new_id("fr");
    sqlx::query(
        "INSERT INTO friend_requests (id, from_principal_id, to_principal_id, note) VALUES (?, ?, ?, ?)",
    )
    .bind(&fr_id)
    .bind(&auth.principal_id)
    .bind(&req.to_principal_id)
    .bind(&req.note)
    .execute(&state.pool)
    .await?;

    let row = sqlx::query_as::<_, FriendRequestRow>(
        "SELECT id, from_principal_id, to_principal_id, note, source_group_id, source_invite_id, status, created_at, decided_at
         FROM friend_requests WHERE id = ?",
    )
    .bind(&fr_id)
    .fetch_one(&state.pool)
    .await?;

    Ok((
        axum::http::StatusCode::CREATED,
        Json(friend_request_dto(&state, &row).await?),
    ))
}

async fn friend_request_dto(state: &AppState, row: &FriendRequestRow) -> Result<FriendRequestDto> {
    let from_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&row.from_principal_id)
        .fetch_one(&state.pool)
        .await?;
    let to_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&row.to_principal_id)
        .fetch_one(&state.pool)
        .await?;

    Ok(FriendRequestDto {
        id: row.id.clone(),
        from_principal_id: row.from_principal_id.clone(),
        from_name,
        to_principal_id: row.to_principal_id.clone(),
        to_name,
        note: row.note.clone(),
        source_group_id: row.source_group_id.clone(),
        source_invite_id: row.source_invite_id.clone(),
        status: row.status.clone(),
        created_at: row.created_at,
        decided_at: row.decided_at,
    })
}

pub async fn list_friend_requests(
    auth: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>> {
    let rows = sqlx::query_as::<_, FriendRequestRow>(
        "SELECT id, from_principal_id, to_principal_id, note, source_group_id, source_invite_id, status, created_at, decided_at
         FROM friend_requests WHERE from_principal_id = ? OR to_principal_id = ?
         ORDER BY created_at DESC",
    )
    .bind(&auth.principal_id)
    .bind(&auth.principal_id)
    .fetch_all(&state.pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        out.push(friend_request_dto(&state, &r).await?);
    }

    Ok(Json(serde_json::json!({ "requests": out })))
}

#[derive(Deserialize)]
pub struct FriendDecisionReq {
    pub action: String, // accept / reject
}

pub async fn decide_friend_request(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(fid): Path<String>,
    Json(req): Json<FriendDecisionReq>,
) -> Result<Json<FriendRequestDto>> {
    let row = sqlx::query_as::<_, FriendRequestRow>(
        "SELECT id, from_principal_id, to_principal_id, note, source_group_id, source_invite_id, status, created_at, decided_at
         FROM friend_requests WHERE id = ?",
    )
    .bind(&fid)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("friend request not found".into()))?;

    if row.to_principal_id != auth.principal_id {
        return Err(ApiError::Forbidden("not your request to decide".into()));
    }
    if row.status != "pending" {
        return Err(ApiError::BadRequest("request already decided".into()));
    }

    let action = req.action.as_str();
    let status = match action {
        "accept" => "accepted",
        "reject" => "rejected",
        _ => return Err(ApiError::BadRequest("action must be accept or reject".into())),
    };

    sqlx::query("UPDATE friend_requests SET status = ?, decided_at = NOW() WHERE id = ?")
        .bind(status)
        .bind(&fid)
        .execute(&state.pool)
        .await?;

    if status == "accepted" {
        // create bidirectional contacts
        let c1 = id::new_id("ct");
        let c2 = id::new_id("ct");
        sqlx::query(
            "INSERT IGNORE INTO contacts (id, owner_principal_id, target_principal_id, target_typ, source) VALUES (?, ?, ?, 'human', 'manual')",
        )
        .bind(&c1)
        .bind(&row.from_principal_id)
        .bind(&row.to_principal_id)
        .execute(&state.pool)
        .await?;
        sqlx::query(
            "INSERT IGNORE INTO contacts (id, owner_principal_id, target_principal_id, target_typ, source) VALUES (?, ?, ?, 'human', 'manual')",
        )
        .bind(&c2)
        .bind(&row.to_principal_id)
        .bind(&row.from_principal_id)
        .execute(&state.pool)
        .await?;
    }

    let updated = sqlx::query_as::<_, FriendRequestRow>(
        "SELECT id, from_principal_id, to_principal_id, note, source_group_id, source_invite_id, status, created_at, decided_at
         FROM friend_requests WHERE id = ?",
    )
    .bind(&fid)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(friend_request_dto(&state, &updated).await?))
}

pub async fn delete_contact(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(cid): Path<String>,
) -> Result<axum::http::StatusCode> {
    let contact = sqlx::query_as::<_, ContactRow>(
        "SELECT owner_principal_id, target_principal_id
         FROM contacts WHERE id = ? AND owner_principal_id = ?",
    )
    .bind(&cid)
    .bind(&auth.principal_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("contact not found".into()))?;

    // soft delete own side; also remove reverse side if it exists
    sqlx::query("UPDATE contacts SET status = 'deleted' WHERE id = ?")
        .bind(&cid)
        .execute(&state.pool)
        .await?;
    sqlx::query(
        "UPDATE contacts SET status = 'deleted' WHERE owner_principal_id = ? AND target_principal_id = ?",
    )
    .bind(&contact.target_principal_id)
    .bind(&contact.owner_principal_id)
    .execute(&state.pool)
    .await?;

    Ok(axum::http::StatusCode::NO_CONTENT)
}

pub async fn personal_link(
    auth: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>> {
    if !auth.is_human() {
        return Err(ApiError::Forbidden("agents cannot create personal links".into()));
    }

    // revoke previous and issue fresh
    sqlx::query("UPDATE personal_links SET status = 'revoked' WHERE owner_principal_id = ?")
        .bind(&auth.principal_id)
        .execute(&state.pool)
        .await?;

    let token = id::new_token();
    sqlx::query("INSERT INTO personal_links (id, owner_principal_id, token) VALUES (?, ?, ?)")
        .bind(id::new_id("pl"))
        .bind(&auth.principal_id)
        .bind(&token)
        .execute(&state.pool)
        .await?;

    // 附带注册邀请码：未注册新人可先注册，再回来添加好友
    let register_token = id::new_token();
    sqlx::query("INSERT INTO registration_invites (id, token, created_by) VALUES (?, ?, ?)")
        .bind(id::new_id("reg"))
        .bind(&register_token)
        .bind(&auth.principal_id)
        .execute(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({
        "token": token,
        "url": format!("{}/p/{}?reg={}", state.config.public_base_url, token, register_token),
        "register_token": register_token,
        "register_url": format!("{}/register?code={}", state.config.public_base_url, register_token),
    })))
}

/// 查询个人邀请链接归属（落地页展示用，无需登录）
pub async fn get_personal_link(
    Path(token): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT owner_principal_id FROM personal_links WHERE token COLLATE utf8mb4_bin = ? AND status = 'active'",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invite link not found or expired".into()))?;

    let owner_id: String = row.get("owner_principal_id");
    let owner_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&owner_id)
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(serde_json::json!({
        "owner": { "id": owner_id, "name": owner_name },
    })))
}

/// 访问者通过个人邀请链接发起好友请求（需登录，由链接主人审核接受/拒绝）。
pub async fn accept_personal_link(
    auth: AuthUser,
    Path(token): Path<String>,
    State(state): State<AppState>,
) -> Result<(axum::http::StatusCode, Json<FriendRequestDto>)> {
    use sqlx::Row;
    if !auth.is_human() {
        return Err(ApiError::Forbidden("agents cannot send friend requests".into()));
    }

    // 个人链接 token 可被猜测：按账号限流，挡住同一账号的在线穷举。
    state
        .rate_limiter
        .enforce(
            &format!("personal-link-accept:{}", auth.principal_id),
            state.config.token_rate_limit,
            std::time::Duration::from_secs(state.config.rate_limit_window_secs),
            "too many attempts, please try later",
        )
        .await?;

    let row = sqlx::query(
        "SELECT owner_principal_id FROM personal_links WHERE token COLLATE utf8mb4_bin = ? AND status = 'active'",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("invite link not found or expired".into()))?;
    let owner_id: String = row.get("owner_principal_id");

    if owner_id == auth.principal_id {
        return Err(ApiError::BadRequest("cannot add yourself".into()));
    }

    // 双向任一命中即视为已是好友。
    let exists = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM contacts WHERE status = 'active'
         AND ((owner_principal_id = ? AND target_principal_id = ?)
           OR (owner_principal_id = ? AND target_principal_id = ?))",
    )
    .bind(&auth.principal_id)
    .bind(&owner_id)
    .bind(&owner_id)
    .bind(&auth.principal_id)
    .fetch_one(&state.pool)
    .await?;
    if exists > 0 {
        return Err(ApiError::Conflict("already friends".into()));
    }

    // 已有 pending 请求 → 幂等返回。
    let pending: Option<String> = sqlx::query_scalar(
        "SELECT id FROM friend_requests WHERE from_principal_id = ? AND to_principal_id = ? AND status = 'pending'",
    )
    .bind(&auth.principal_id)
    .bind(&owner_id)
    .fetch_optional(&state.pool)
    .await?;

    let fr_id = match pending {
        Some(existing) => existing,
        None => {
            let fr_id = id::new_id("fr");
            sqlx::query(
                "INSERT INTO friend_requests (id, from_principal_id, to_principal_id, note) VALUES (?, ?, ?, ?)",
            )
            .bind(&fr_id)
            .bind(&auth.principal_id)
            .bind(&owner_id)
            .bind(Some("via personal link"))
            .execute(&state.pool)
            .await?;
            fr_id
        }
    };

    let row = sqlx::query_as::<_, FriendRequestRow>(
        "SELECT id, from_principal_id, to_principal_id, note, source_group_id, source_invite_id, status, created_at, decided_at
         FROM friend_requests WHERE id = ?",
    )
    .bind(&fr_id)
    .fetch_one(&state.pool)
    .await?;

    Ok((
        axum::http::StatusCode::CREATED,
        Json(friend_request_dto(&state, &row).await?),
    ))
}
