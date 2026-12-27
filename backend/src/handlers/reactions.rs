use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::Json;
use serde::Deserialize;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::models::ReactionSummaryDto;
use crate::state::AppState;

use super::messages::{load_reactions, seat_permissions, REACTIONS};

fn validate_reaction(reaction: &str) -> Result<()> {
    if !REACTIONS.contains(&reaction) {
        return Err(ApiError::BadRequest("invalid reaction".into()));
    }
    Ok(())
}

/// 校验消息归属本群，返回消息 id
async fn check_message(state: &AppState, gid: &str, mid: &str) -> Result<()> {
    let exists: Option<String> = sqlx::query_scalar(
        "SELECT id FROM messages WHERE id = ? AND group_id = ? AND kind != 'system'",
    )
    .bind(mid)
    .bind(gid)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_none() {
        return Err(ApiError::NotFound("message not found".into()));
    }
    Ok(())
}

/// 添加表情需要「写」权限（与发消息一致：reaction 即一种轻量回复）
async fn check_react_permission(state: &AppState, auth: &AuthUser, gid: &str) -> Result<()> {
    let membership = access::active_membership(&state.pool, gid, &auth.principal_id).await?;
    if auth.is_non_human() {
        let perms = seat_permissions(&membership);
        if !perms.get("send").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Err(ApiError::Forbidden("non-human seat has no send permission".into()));
        }
    }
    Ok(())
}

async fn message_reactions(
    state: &AppState,
    mid: &str,
    viewer_id: &str,
) -> Result<Vec<ReactionSummaryDto>> {
    Ok(load_reactions(&state.pool, &[mid.to_string()], viewer_id)
        .await?
        .remove(mid)
        .unwrap_or_default())
}

#[derive(Deserialize)]
pub struct AddReactionReq {
    pub reaction: String,
}

/// PUT /v1/groups/:gid/messages/:mid/reactions — 给消息添加表情（幂等）
pub async fn add_reaction(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((gid, mid)): Path<(String, String)>,
    Json(req): Json<AddReactionReq>,
) -> Result<Json<serde_json::Value>> {
    check_react_permission(&state, &auth, &gid).await?;
    validate_reaction(&req.reaction)?;
    check_message(&state, &gid, &mid).await?;

    sqlx::query(
        "INSERT IGNORE INTO message_reactions (message_id, group_id, principal_id, reaction) VALUES (?, ?, ?, ?)",
    )
    .bind(&mid)
    .bind(&gid)
    .bind(&auth.principal_id)
    .bind(&req.reaction)
    .execute(&state.pool)
    .await?;

    state.notifiers.notify_group(&gid).await;
    let reactions = message_reactions(&state, &mid, &auth.principal_id).await?;
    Ok(Json(serde_json::json!({ "reactions": reactions })))
}

/// DELETE /v1/groups/:gid/messages/:mid/reactions/:reaction — 移除自己添加的表情
pub async fn remove_reaction(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((gid, mid, reaction)): Path<(String, String, String)>,
) -> Result<Json<serde_json::Value>> {
    check_react_permission(&state, &auth, &gid).await?;
    validate_reaction(&reaction)?;

    sqlx::query(
        "DELETE FROM message_reactions WHERE message_id = ? AND group_id = ? AND principal_id = ? AND reaction = ?",
    )
    .bind(&mid)
    .bind(&gid)
    .bind(&auth.principal_id)
    .bind(&reaction)
    .execute(&state.pool)
    .await?;

    state.notifiers.notify_group(&gid).await;
    let reactions = message_reactions(&state, &mid, &auth.principal_id).await?;
    Ok(Json(serde_json::json!({ "reactions": reactions })))
}

#[derive(Deserialize)]
pub struct ListReactionsQuery {
    /// 只返回 seq 大于该值的消息的表情（配合前端已加载的消息窗口）
    pub after_seq: Option<i64>,
}

/// GET /v1/groups/:gid/reactions?after_seq=N — 批量拉取消息表情（轮询增量刷新用）
pub async fn list_group_reactions(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Query(q): Query<ListReactionsQuery>,
) -> Result<Json<serde_json::Value>> {
    let membership = access::active_membership(&state.pool, &gid, &auth.principal_id).await?;
    if auth.is_non_human() {
        let perms = seat_permissions(&membership);
        if !perms.get("read").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Err(ApiError::Forbidden("non-human seat has no read permission".into()));
        }
    }

    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM messages WHERE group_id = ? AND seq > ? ORDER BY seq ASC LIMIT 500",
    )
    .bind(&gid)
    .bind(q.after_seq.unwrap_or(0))
    .fetch_all(&state.pool)
    .await?;

    let map: HashMap<String, Vec<ReactionSummaryDto>> =
        load_reactions(&state.pool, &ids, &auth.principal_id).await?;
    Ok(Json(serde_json::json!({ "reactions": map })))
}
