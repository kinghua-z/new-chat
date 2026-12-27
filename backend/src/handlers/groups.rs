use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::handlers::messages::insert_system_message;
use crate::id;
use crate::models::{GroupDto, GroupRow, MemberRow, MEMBER_COLS};
use crate::state::AppState;

fn to_dto(row: &GroupRow, my_role: Option<String>) -> GroupDto {
    GroupDto {
        id: row.id.clone(),
        name: row.name.clone(),
        topic: row.topic.clone(),
        description: row.description.clone(),
        rules: row.rules.clone(),
        owner_id: row.owner_id.clone(),
        invite_policy: row.invite_policy.clone(),
        agent_join_approval: row.agent_join_approval.clone(),
        at_all_policy: row.at_all_policy.clone(),
        status: row.status.clone(),
        created_at: row.created_at,
        updated_at: row.updated_at,
        my_role,
    }
}

#[derive(Deserialize)]
pub struct CreateGroupReq {
    pub name: String,
    pub topic: Option<String>,
    pub description: Option<String>,
    pub rules: Option<String>,
    /// 建群时从联系人中选入的智能体（全局唯一 agent_id）。
    pub agent_ids: Option<Vec<String>>,
    /// 谁可以邀请成员（默认 all_members）。
    pub invite_policy: Option<String>,
    /// agent 入群是否需审批（默认 none）。
    pub agent_join_approval: Option<String>,
    /// 谁可以 @all（默认 all_members）。
    pub at_all_policy: Option<String>,
}

pub async fn create_group(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<CreateGroupReq>,
) -> Result<(axum::http::StatusCode, Json<GroupDto>)> {
    if !auth.is_human() {
        return Err(ApiError::Forbidden("only humans can create groups".into()));
    }
    let name = req.name.trim().to_string();
    if name.is_empty() || name.len() > 255 {
        return Err(ApiError::BadRequest("group name is required".into()));
    }

    // 群设置默认值：代码显式兜底，不依赖 DB 列默认。
    let invite_policy = req.invite_policy.unwrap_or_else(|| "all_members".to_string());
    let agent_join_approval = req.agent_join_approval.unwrap_or_else(|| "none".to_string());
    let at_all_policy = req.at_all_policy.unwrap_or_else(|| "all_members".to_string());
    for (col, v) in [
        ("invite_policy", &invite_policy),
        ("agent_join_approval", &agent_join_approval),
        ("at_all_policy", &at_all_policy),
    ] {
        if !["owner_manager_only", "all_members", "none", "required"].contains(&v.as_str()) {
            return Err(ApiError::BadRequest(format!("invalid value for {col}")));
        }
    }

    let group_id = id::new_id("grp");
    let member_id = id::new_id("mem");

    // 初始智能体：去重并校验为 agent（建群时从联系人中选择）。
    let mut seen = std::collections::HashSet::new();
    let agent_ids: Vec<String> = req
        .agent_ids
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .filter(|s| seen.insert(s.clone()))
        .collect();
    for aid in &agent_ids {
        let typ: Option<String> = sqlx::query_scalar("SELECT typ FROM principals WHERE id = ?")
            .bind(aid)
            .fetch_optional(&state.pool)
            .await?;
        if typ.as_deref() != Some("agent") {
            return Err(ApiError::BadRequest(format!("invalid agent_id: {aid}")));
        }
    }

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO chat_groups (id, name, topic, description, rules, owner_id, invite_policy, agent_join_approval, at_all_policy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&group_id)
    .bind(&name)
    .bind(&req.topic)
    .bind(&req.description)
    .bind(&req.rules)
    .bind(&auth.principal_id)
    .bind(&invite_policy)
    .bind(&agent_join_approval)
    .bind(&at_all_policy)
    .execute(&mut *tx)
    .await?;

    sqlx::query("INSERT INTO group_counters (group_id, next_seq) VALUES (?, 1)")
        .bind(&group_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        "INSERT INTO group_members (id, group_id, principal_id, role, state) VALUES (?, ?, ?, 'owner', 'active')",
    )
    .bind(&member_id)
    .bind(&group_id)
    .bind(&auth.principal_id)
    .execute(&mut *tx)
    .await?;

    // 初始智能体席位：直接 active，不交接 key（智能体用已有全局 api_key，通过 /v1/me/groups 发现）。
    for aid in &agent_ids {
        let mid = id::new_id("mem");
        sqlx::query(
            "INSERT INTO group_members (id, group_id, principal_id, role, state, invited_by, permissions)
             VALUES (?, ?, ?, 'member', 'active', ?, ?)",
        )
        .bind(&mid)
        .bind(&group_id)
        .bind(aid)
        .bind(&auth.principal_id)
        .bind(serde_json::to_string(&serde_json::json!({"read": true, "send": true})).ok())
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    let row = access::get_group(&state.pool, &group_id).await?;
    Ok((axum::http::StatusCode::CREATED, Json(to_dto(&row, Some("owner".into())))))
}

pub async fn list_groups(
    auth: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>> {
    let rows = sqlx::query_as::<_, GroupRow>(
        "SELECT g.id, g.name, g.topic, g.description, g.rules, g.owner_id, g.invite_policy, g.agent_join_approval, g.at_all_policy, g.status, g.created_at, g.updated_at
         FROM chat_groups g
         JOIN group_members m ON m.group_id = g.id
         WHERE m.principal_id = ? AND m.state = 'active' AND g.status = 'active'
         ORDER BY g.updated_at DESC",
    )
    .bind(&auth.principal_id)
    .fetch_all(&state.pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let role = sqlx::query_scalar::<_, String>(
            "SELECT role FROM group_members WHERE group_id = ? AND principal_id = ? AND state = 'active'",
        )
        .bind(&r.id)
        .bind(&auth.principal_id)
        .fetch_one(&state.pool)
        .await?;
        out.push(to_dto(&r, Some(role)));
    }

    Ok(Json(serde_json::json!({ "groups": out })))
}

pub async fn get_group(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
) -> Result<Json<GroupDto>> {
    let m = access::active_membership(&state.pool, &gid, &auth.principal_id).await?;
    let row = access::get_group(&state.pool, &gid).await?;
    Ok(Json(to_dto(&row, Some(m.role))))
}

#[derive(Deserialize)]
pub struct PatchGroupReq {
    pub name: Option<String>,
    pub topic: Option<String>,
    pub description: Option<String>,
    pub rules: Option<String>,
}

pub async fn patch_group(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<PatchGroupReq>,
) -> Result<Json<GroupDto>> {
    let m = access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let mut sets: Vec<String> = Vec::new();
    let mut binds: Vec<String> = Vec::new();

    if let Some(name) = &req.name {
        let name = name.trim().to_string();
        if name.is_empty() {
            return Err(ApiError::BadRequest("group name is required".into()));
        }
        sets.push("name = ?".into());
        binds.push(name);
    }
    if let Some(topic) = &req.topic {
        sets.push("topic = ?".into());
        binds.push(topic.clone());
    }
    if let Some(description) = &req.description {
        sets.push("description = ?".into());
        binds.push(description.clone());
    }
    if let Some(rules) = &req.rules {
        sets.push("rules = ?".into());
        binds.push(rules.clone());
    }

    if sets.is_empty() {
        let row = access::get_group(&state.pool, &gid).await?;
        return Ok(Json(to_dto(&row, Some(m.role))));
    }

    let sql = format!("UPDATE chat_groups SET {} WHERE id = ?", sets.join(", "));
    let mut q = sqlx::query(&sql);
    for b in &binds {
        q = q.bind(b);
    }
    q.bind(&gid).execute(&state.pool).await?;

    if req.name.is_some() {
        let _ = insert_system_message(
            &state,
            &gid,
            &format!("群信息已更新"),
        )
        .await;
    }

    let row = access::get_group(&state.pool, &gid).await?;
    Ok(Json(to_dto(&row, Some(m.role))))
}

#[derive(Deserialize)]
pub struct PatchSettingsReq {
    pub invite_policy: Option<String>,
    pub agent_join_approval: Option<String>,
    pub at_all_policy: Option<String>,
}

pub async fn patch_settings(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<PatchSettingsReq>,
) -> Result<Json<GroupDto>> {
    let m = access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let mut sets: Vec<String> = Vec::new();
    let mut binds: Vec<String> = Vec::new();
    for (col, val) in [
        ("invite_policy", req.invite_policy),
        ("agent_join_approval", req.agent_join_approval),
        ("at_all_policy", req.at_all_policy),
    ] {
        if let Some(v) = val {
            if !["owner_manager_only", "all_members", "none", "required"].contains(&v.as_str()) {
                return Err(ApiError::BadRequest(format!("invalid value for {col}")));
            }
            sets.push(format!("{col} = ?"));
            binds.push(v);
        }
    }

    if !sets.is_empty() {
        let sql = format!("UPDATE chat_groups SET {} WHERE id = ?", sets.join(", "));
        let mut q = sqlx::query(&sql);
        for b in &binds {
            q = q.bind(b);
        }
        q.bind(&gid).execute(&state.pool).await?;
    }

    let row = access::get_group(&state.pool, &gid).await?;
    Ok(Json(to_dto(&row, Some(m.role))))
}

#[derive(Deserialize)]
pub struct TransferReq {
    pub to_principal_id: String,
}

pub async fn transfer(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<TransferReq>,
) -> Result<Json<GroupDto>> {
    access::require_owner(&state.pool, &gid, &auth.principal_id).await?;

    // target must be an active human member (not an agent)
    let target = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE group_id = ? AND principal_id = ? AND state = 'active'",
    ))
    .bind(&gid)
    .bind(&req.to_principal_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("target member not found".into()))?;

    let target_typ = sqlx::query_scalar::<_, String>(
        "SELECT typ FROM principals WHERE id = ?",
    )
    .bind(&target.principal_id)
    .fetch_one(&state.pool)
    .await?;

    if target_typ != "human" {
        return Err(ApiError::BadRequest("owner can only be transferred to a human".into()));
    }

    let mut tx = state.pool.begin().await?;
    sqlx::query("UPDATE chat_groups SET owner_id = ? WHERE id = ?")
        .bind(&target.principal_id)
        .bind(&gid)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE group_members SET role = 'member' WHERE group_id = ? AND principal_id = ?")
        .bind(&gid)
        .bind(&auth.principal_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND principal_id = ?")
        .bind(&gid)
        .bind(&target.principal_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let _ = insert_system_message(&state, &gid, "群主已转让").await;

    let row = access::get_group(&state.pool, &gid).await?;
    let my_role = sqlx::query_scalar::<_, String>(
        "SELECT role FROM group_members WHERE group_id = ? AND principal_id = ? AND state = 'active'",
    )
    .bind(&gid)
    .bind(&auth.principal_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(to_dto(&row, Some(my_role))))
}

pub async fn dissolve(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
) -> Result<axum::http::StatusCode> {
    access::require_owner(&state.pool, &gid, &auth.principal_id).await?;
    sqlx::query("UPDATE chat_groups SET status = 'dissolved' WHERE id = ?")
        .bind(&gid)
        .execute(&state.pool)
        .await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

pub async fn leave(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
) -> Result<axum::http::StatusCode> {
    let m = access::active_membership(&state.pool, &gid, &auth.principal_id).await?;
    if m.role == "owner" {
        return Err(ApiError::BadRequest("owner must transfer before leaving".into()));
    }
    sqlx::query("UPDATE group_members SET state = 'left' WHERE group_id = ? AND principal_id = ?")
        .bind(&gid)
        .bind(&auth.principal_id)
        .execute(&state.pool)
        .await?;

    let _ = insert_system_message(&state, &gid, &format!("{} 离开了群", auth.name)).await;
    Ok(axum::http::StatusCode::NO_CONTENT)
}
