use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;
use sqlx::MySqlPool;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::models::{AgentProfileDto, AgentProfileRow};
use crate::state::AppState;

/// 读一个 agent 的 profile（含 principals.name 与主人显示名）。
async fn load_profile(pool: &MySqlPool, agent_id: &str) -> Result<AgentProfileDto> {
    let row = sqlx::query_as::<_, AgentProfileRow>(
        "SELECT principal_id, owner_id, persona, avatar, red_lines, status
         FROM agent_profiles WHERE principal_id = ?",
    )
    .bind(agent_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| ApiError::NotFound("agent profile not found".into()))?;

    let name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(agent_id)
        .fetch_optional(pool)
        .await?
        .unwrap_or_default();

    let owner_name: String = sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
        .bind(&row.owner_id)
        .fetch_optional(pool)
        .await?
        .unwrap_or_default();

    Ok(AgentProfileDto {
        agent_id: row.principal_id,
        name,
        owner_id: row.owner_id,
        owner_name,
        persona: row.persona,
        avatar: row.avatar,
        red_lines: row.red_lines,
        status: row.status,
    })
}

/// agent 读自己的 profile（self，走 /me 模式）。
pub async fn get_my_profile(
    auth: AuthUser,
    State(state): State<AppState>,
) -> Result<Json<AgentProfileDto>> {
    load_profile(&state.pool, &auth.principal_id).await.map(Json)
}

/// 主人读某 agent 的 profile。
pub async fn get_agent_profile(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(agent_id): Path<String>,
) -> Result<Json<AgentProfileDto>> {
    access::require_agent_owner(&state.pool, &agent_id, &auth.principal_id).await?;
    load_profile(&state.pool, &agent_id).await.map(Json)
}

#[derive(Deserialize)]
pub struct UpdateProfileReq {
    /// 显示名（写 principals.name）。空则拒绝。
    pub name: Option<String>,
    pub persona: Option<String>,
    pub avatar: Option<String>,
    pub red_lines: Option<String>,
}

/// 主人更新某 agent 的 profile。name 空则拒绝；其余字段空字符串表示清除（置 NULL）。
pub async fn update_agent_profile(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(agent_id): Path<String>,
    Json(req): Json<UpdateProfileReq>,
) -> Result<Json<AgentProfileDto>> {
    access::require_agent_owner(&state.pool, &agent_id, &auth.principal_id).await?;

    if let Some(name) = req.name.as_deref().map(str::trim) {
        if name.is_empty() {
            return Err(ApiError::BadRequest("name must not be empty".into()));
        }
        sqlx::query("UPDATE principals SET name = ? WHERE id = ?")
            .bind(name)
            .bind(&agent_id)
            .execute(&state.pool)
            .await?;
        // 改名后主动失效显示名缓存，立即生效
        state.name_cache.invalidate(&agent_id).await;
    }

    // 可选字段：None=不改；Some(空串)=清除为 NULL；Some(非空)=设置。
    for (column, raw) in [
        ("persona", req.persona.as_deref()),
        ("avatar", req.avatar.as_deref()),
        ("red_lines", req.red_lines.as_deref()),
    ] {
        if let Some(s) = raw {
            let v: Option<String> = if s.trim().is_empty() {
                None
            } else {
                Some(s.trim().to_string())
            };
            let sql = format!("UPDATE agent_profiles SET {column} = ? WHERE principal_id = ?");
            sqlx::query(&sql)
                .bind(v)
                .bind(&agent_id)
                .execute(&state.pool)
                .await?;
        }
    }

    load_profile(&state.pool, &agent_id).await.map(Json)
}
