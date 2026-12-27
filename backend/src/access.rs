use sqlx::MySqlPool;

use crate::error::{ApiError, Result};
use crate::models::{GroupRow, MemberRow, GROUP_COLS, MEMBER_COLS};

/// Minimum role rank to pass a guard. order: owner > manager > member.
pub fn role_rank(role: &str) -> u8 {
    match role {
        "owner" => 3,
        "manager" => 2,
        _ => 1,
    }
}

pub fn is_manager_or_above(member: &MemberRow) -> bool {
    role_rank(&member.role) >= 2
}

pub fn is_owner(member: &MemberRow) -> bool {
    member.role == "owner"
}

/// Fetch an active membership; 404 when absent or not active.
pub async fn active_membership(
    pool: &MySqlPool,
    group_id: &str,
    principal_id: &str,
) -> Result<MemberRow> {
    let row = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE group_id = ? AND principal_id = ? AND state = 'active'",
    ))
    .bind(group_id)
    .bind(principal_id)
    .fetch_optional(pool)
    .await?;

    row.ok_or_else(|| ApiError::NotFound("membership not found".into()))
}

pub async fn any_membership(
    pool: &MySqlPool,
    group_id: &str,
    principal_id: &str,
) -> Result<MemberRow> {
    let row = sqlx::query_as::<_, MemberRow>(&format!(
        "SELECT {MEMBER_COLS} FROM group_members WHERE group_id = ? AND principal_id = ?",
    ))
    .bind(group_id)
    .bind(principal_id)
    .fetch_optional(pool)
    .await?;

    row.ok_or_else(|| ApiError::NotFound("membership not found".into()))
}

pub async fn get_group(pool: &MySqlPool, group_id: &str) -> Result<GroupRow> {
    let row = sqlx::query_as::<_, GroupRow>(&format!(
        "SELECT {GROUP_COLS} FROM chat_groups WHERE id = ?",
    ))
    .bind(group_id)
    .fetch_optional(pool)
    .await?;

    row.ok_or_else(|| ApiError::NotFound("group not found".into()))
}

/// Require the caller to be a manager or owner of the group.
pub async fn require_manager(
    pool: &MySqlPool,
    group_id: &str,
    principal_id: &str,
) -> Result<MemberRow> {
    let m = active_membership(pool, group_id, principal_id).await?;
    if !is_manager_or_above(&m) {
        return Err(ApiError::Forbidden("requires manager or owner".into()));
    }
    Ok(m)
}

/// Require the caller to be the owner.
pub async fn require_owner(
    pool: &MySqlPool,
    group_id: &str,
    principal_id: &str,
) -> Result<MemberRow> {
    let m = active_membership(pool, group_id, principal_id).await?;
    if !is_owner(&m) {
        return Err(ApiError::Forbidden("requires owner".into()));
    }
    Ok(m)
}

/// Require the caller to be the agent's owner（agent 级、跨群）.
pub async fn require_agent_owner(
    pool: &MySqlPool,
    agent_id: &str,
    caller_id: &str,
) -> Result<()> {
    let owner_id: Option<String> =
        sqlx::query_scalar("SELECT owner_id FROM agent_profiles WHERE principal_id = ?")
            .bind(agent_id)
            .fetch_optional(pool)
            .await?;

    let owner_id =
        owner_id.ok_or_else(|| ApiError::NotFound("agent profile not found".into()))?;
    if owner_id != caller_id {
        return Err(ApiError::Forbidden("requires agent owner".into()));
    }
    Ok(())
}

/// Require the caller to be the service's owner（service 级、跨群）.
pub async fn require_service_owner(
    pool: &MySqlPool,
    service_id: &str,
    caller_id: &str,
) -> Result<()> {
    let owner_id: Option<String> =
        sqlx::query_scalar("SELECT owner_id FROM service_profiles WHERE principal_id = ?")
            .bind(service_id)
            .fetch_optional(pool)
            .await?;

    let owner_id =
        owner_id.ok_or_else(|| ApiError::NotFound("service profile not found".into()))?;
    if owner_id != caller_id {
        return Err(ApiError::Forbidden("requires service owner".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::MemberRow;

    fn member(role: &str) -> MemberRow {
        MemberRow {
            id: "mem_1".into(),
            group_id: "grp_1".into(),
            principal_id: "hum_1".into(),
            role: role.into(),
            state: "active".into(),
            permissions: None,
            last_read_seq: 0,
            created_at: chrono::Utc::now().naive_utc(),
        }
    }

    #[test]
    fn role_rank_ordering() {
        assert!(role_rank("owner") > role_rank("manager"));
        assert!(role_rank("manager") > role_rank("member"));
        assert_eq!(role_rank("member"), role_rank("unknown"));
    }

    #[test]
    fn role_predicates() {
        assert!(is_owner(&member("owner")));
        assert!(is_manager_or_above(&member("owner")));
        assert!(is_manager_or_above(&member("manager")));
        assert!(!is_manager_or_above(&member("member")));
        assert!(!is_owner(&member("manager")));
    }
}
