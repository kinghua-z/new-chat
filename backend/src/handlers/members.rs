use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;
use sqlx::MySqlPool;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::handlers::messages::insert_system_message;
use crate::models::{MemberDto, MemberRow, MEMBER_COLS};
use crate::state::AppState;

pub async fn member_dto(pool: &MySqlPool, m: &MemberRow) -> Result<MemberDto> {
    let (name, typ, platform): (String, String, Option<String>) =
        sqlx::query_as("SELECT name, typ, platform FROM principals WHERE id = ?")
            .bind(&m.principal_id)
            .fetch_one(pool)
            .await?;

    let permissions = m
        .permissions
        .as_deref()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok());

    Ok(MemberDto {
        id: m.id.clone(),
        group_id: m.group_id.clone(),
        principal_id: m.principal_id.clone(),
        name,
        typ,
        platform,
        role: m.role.clone(),
        state: m.state.clone(),
        permissions,
        last_read_seq: m.last_read_seq,
        created_at: m.created_at,
    })
}

pub async fn list_members(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
) -> Result<Json<serde_json::Value>> {
    access::active_membership(&state.pool, &gid, &auth.principal_id).await?;

    let rows = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE group_id = ? AND state IN ('active', 'pending') ORDER BY FIELD(role, 'owner', 'manager', 'member'), created_at ASC",
    ))
    .bind(&gid)
    .fetch_all(&state.pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        out.push(member_dto(&state.pool, &r).await?);
    }

    Ok(Json(serde_json::json!({ "members": out })))
}

pub async fn remove_member(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((gid, mid)): Path<(String, String)>,
) -> Result<axum::http::StatusCode> {
    let caller = access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let target = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ? AND group_id = ?",
    ))
    .bind(&mid)
    .bind(&gid)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("member not found".into()))?;

    if target.role == "owner" {
        return Err(ApiError::Forbidden("cannot remove the owner".into()));
    }
    if caller.role == "manager" && target.role != "member" {
        return Err(ApiError::Forbidden("manager can only remove members".into()));
    }

    sqlx::query("UPDATE group_members SET state = 'removed' WHERE id = ?")
        .bind(&mid)
        .execute(&state.pool)
        .await?;

    let target_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&target.principal_id)
        .fetch_one(&state.pool)
        .await?;
    let _ = insert_system_message(&state, &gid, &format!("{target_name} 被移出群")).await;

    Ok(axum::http::StatusCode::NO_CONTENT)
}

pub async fn approve(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((gid, mid)): Path<(String, String)>,
) -> Result<Json<MemberDto>> {
    access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let target = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ? AND group_id = ? AND state = 'pending'",
    ))
    .bind(&mid)
    .bind(&gid)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("pending member not found".into()))?;

    sqlx::query("UPDATE group_members SET state = 'active' WHERE id = ?")
        .bind(&mid)
        .execute(&state.pool)
        .await?;

    // Activate the principal's pending API key (one global key per agent).
    // The key is not group-scoped, so approval in any group activates it.
    sqlx::query(
        "UPDATE api_keys SET status = 'active' WHERE principal_id = ? AND status = 'pending'",
    )
    .bind(&target.principal_id)
    .execute(&state.pool)
    .await?;

    let name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&target.principal_id)
        .fetch_one(&state.pool)
        .await?;
    let _ = insert_system_message(&state, &gid, &format!("{name} 已加入群")).await;

    let updated = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ?",
    ))
    .bind(&mid)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(member_dto(&state.pool, &updated).await?))
}

pub async fn reject(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((gid, mid)): Path<(String, String)>,
) -> Result<axum::http::StatusCode> {
    access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    sqlx::query("UPDATE group_members SET state = 'removed' WHERE id = ? AND group_id = ? AND state = 'pending'")
        .bind(&mid)
        .bind(&gid)
        .execute(&state.pool)
        .await?;

    Ok(axum::http::StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct AppointManagerReq {
    pub principal_id: String,
}

pub async fn appoint_manager(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<AppointManagerReq>,
) -> Result<Json<MemberDto>> {
    access::require_owner(&state.pool, &gid, &auth.principal_id).await?;

    let target = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE group_id = ? AND principal_id = ? AND state = 'active'",
    ))
    .bind(&gid)
    .bind(&req.principal_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("member not found".into()))?;

    sqlx::query("UPDATE group_members SET role = 'manager' WHERE id = ?")
        .bind(&target.id)
        .execute(&state.pool)
        .await?;

    let updated = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ?",
    ))
    .bind(&target.id)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(member_dto(&state.pool, &updated).await?))
}

pub async fn demote_manager(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((gid, mid)): Path<(String, String)>,
) -> Result<Json<MemberDto>> {
    access::require_owner(&state.pool, &gid, &auth.principal_id).await?;

    sqlx::query("UPDATE group_members SET role = 'member' WHERE id = ? AND group_id = ? AND role = 'manager'")
        .bind(&mid)
        .bind(&gid)
        .execute(&state.pool)
        .await?;

    let updated = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ?",
    ))
    .bind(&mid)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(member_dto(&state.pool, &updated).await?))
}

#[derive(Deserialize)]
pub struct UpdatePermissionsReq {
    pub read: Option<bool>,
    pub send: Option<bool>,
    pub invite: Option<bool>,
    pub remove_member: Option<bool>,
    pub change_settings: Option<bool>,
}

pub async fn update_permissions(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((gid, mid)): Path<(String, String)>,
    Json(req): Json<UpdatePermissionsReq>,
) -> Result<Json<MemberDto>> {
    access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let target = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ? AND group_id = ?",
    ))
    .bind(&mid)
    .bind(&gid)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("member not found".into()))?;

    let mut perms: serde_json::Value = target
        .permissions
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| serde_json::json!({}));

    let map = perms.as_object_mut().expect("permissions is object");
    for (key, val) in [
        ("read", req.read),
        ("send", req.send),
        ("invite", req.invite),
        ("remove_member", req.remove_member),
        ("change_settings", req.change_settings),
    ] {
        if let Some(v) = val {
            map.insert(key.to_string(), serde_json::Value::Bool(v));
        }
    }

    sqlx::query("UPDATE group_members SET permissions = ? WHERE id = ?")
        .bind(serde_json::to_string(&perms).map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?)
        .bind(&mid)
        .execute(&state.pool)
        .await?;

    let updated = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE id = ?",
    ))
    .bind(&mid)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(member_dto(&state.pool, &updated).await?))
}

pub async fn member_by_principal(
    state: &AppState,
    group_id: &str,
    principal_id: &str,
) -> Result<MemberDto> {
    let m = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE group_id = ? AND principal_id = ?",
    ))
    .bind(group_id)
    .bind(principal_id)
    .fetch_one(&state.pool)
    .await?;
    member_dto(&state.pool, &m).await
}
