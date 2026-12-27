use axum::extract::{Path, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::handlers::agents::{add_managed_contact, ensure_managed_seat, issue_api_key, member_response};
use crate::handlers::messages::insert_system_message;
use crate::id;
use crate::models::{MemberDto, ServiceProfileDto, ServiceProfileRow};
use crate::state::AppState;

/// 读一个 service 的 profile（含 principals.name 与主人显示名）。
async fn load_service_profile(pool: &MySqlPool, service_id: &str) -> Result<ServiceProfileDto> {
    let row = sqlx::query_as::<_, ServiceProfileRow>(
        "SELECT principal_id, owner_id, description, status
         FROM service_profiles WHERE principal_id = ?",
    )
    .bind(service_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("service profile not found".into()))?;

    let name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(service_id)
        .fetch_optional(pool)
        .await?
        .unwrap_or_default();

    let owner_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&row.owner_id)
        .fetch_optional(pool)
        .await?
        .unwrap_or_default();

    Ok(ServiceProfileDto {
        service_id: row.principal_id,
        name,
        owner_id: row.owner_id,
        owner_name,
        description: row.description,
        status: row.status,
    })
}

// ---- 人维度创建 service（发一次性 sk_ key）----

#[derive(Deserialize)]
pub struct CreateServiceReq {
    pub name: String,
    pub description: Option<String>,
}

#[derive(Serialize)]
pub struct CreateServiceResp {
    pub service_id: String,
    pub name: String,
    /// 一次性展示的凭证（`sk_...`）。service 用它换 JWT 后调用 OpenAPI。
    pub api_key: String,
}

pub async fn create_service(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<CreateServiceReq>,
) -> Result<(axum::http::StatusCode, Json<CreateServiceResp>)> {
    // service 是人维度归属的资产，仅人类可创建
    if !auth.is_human() {
        return Err(ApiError::Forbidden("only humans can create services".into()));
    }

    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::BadRequest("service name is required".into()));
    }
    if name.len() > 128 {
        return Err(ApiError::BadRequest("service name too long".into()));
    }

    let description = req
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let service_id = id::new_id("svc");
    let mut tx = state.pool.begin().await?;
    sqlx::query("INSERT INTO principals (id, typ, name) VALUES (?, 'service', ?)")
        .bind(&service_id)
        .bind(&name)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO service_profiles (principal_id, owner_id, description) VALUES (?, ?, ?)",
    )
    .bind(&service_id)
    .bind(&auth.principal_id)
    .bind(description)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    // service 由 owner 主动创建，无需审批，直接 active。新身份必无既有 key。
    let api_key = issue_api_key(&state, &service_id, "sk", "active")
        .await?
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("failed to issue service key")))?;

    // 加入 owner 通讯录，前端由此发现并拉群（target_typ = service）
    add_managed_contact(&state, &auth.principal_id, &service_id, "service").await?;

    Ok((
        axum::http::StatusCode::CREATED,
        Json(CreateServiceResp {
            service_id,
            name,
            api_key,
        }),
    ))
}

// ---- 拉已有 service 进群（direct-add，复用 ensure_managed_seat 内核）----

#[derive(Deserialize)]
pub struct AddServiceReq {
    pub service_id: String,
}

pub async fn add_service_to_group(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    Json(req): Json<AddServiceReq>,
) -> Result<(axum::http::StatusCode, Json<MemberDto>)> {
    access::require_manager(&state.pool, &gid, &auth.principal_id).await?;

    let sname: Option<String> = sqlx::query_scalar(
        "SELECT name FROM principals WHERE id = ? AND typ = 'service'",
    )
    .bind(&req.service_id)
    .fetch_optional(&state.pool)
    .await?;
    let sname = sname.ok_or(ApiError::NotFound("service not found".into()))?;

    // service 默认只读（send=false），与 agent 的 read+send 区分
    let member_id = ensure_managed_seat(
        &state.pool,
        &gid,
        &req.service_id,
        &auth.principal_id,
        false,
    )
    .await?;

    add_managed_contact(&state, &auth.principal_id, &req.service_id, "service").await?;
    let _ = insert_system_message(&state, &gid, &format!("Service {sname} 已接入")).await;

    member_response(&state, member_id).await
}

// ---- service profile（owner 读写）----

/// owner 读某 service 的 profile。
pub async fn get_service_profile(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(service_id): Path<String>,
) -> Result<Json<ServiceProfileDto>> {
    access::require_service_owner(&state.pool, &service_id, &auth.principal_id).await?;
    load_service_profile(&state.pool, &service_id).await.map(Json)
}

#[derive(Deserialize)]
pub struct UpdateServiceProfileReq {
    /// 显示名（写 principals.name）。空则拒绝。
    pub name: Option<String>,
    pub description: Option<String>,
}

/// owner 更新某 service 的 profile。
pub async fn update_service_profile(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(service_id): Path<String>,
    Json(req): Json<UpdateServiceProfileReq>,
) -> Result<Json<ServiceProfileDto>> {
    access::require_service_owner(&state.pool, &service_id, &auth.principal_id).await?;

    if let Some(name) = req.name.as_deref().map(str::trim) {
        if name.is_empty() {
            return Err(ApiError::BadRequest("name must not be empty".into()));
        }
        sqlx::query("UPDATE principals SET name = ? WHERE id = ?")
            .bind(name)
            .bind(&service_id)
            .execute(&state.pool)
            .await?;
        state.name_cache.invalidate(&service_id).await;
    }

    if let Some(desc) = req.description.as_deref() {
        let v: Option<String> = if desc.trim().is_empty() {
            None
        } else {
            Some(desc.trim().to_string())
        };
        sqlx::query("UPDATE service_profiles SET description = ? WHERE principal_id = ?")
            .bind(v)
            .bind(&service_id)
            .execute(&state.pool)
            .await?;
    }

    load_service_profile(&state.pool, &service_id).await.map(Json)
}