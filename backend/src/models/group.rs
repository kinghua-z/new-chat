pub const GROUP_COLS: &str = "id, name, topic, description, rules, owner_id, invite_policy, agent_join_approval, at_all_policy, status, created_at, updated_at";

#[derive(sqlx::FromRow)]
pub struct GroupRow {
    pub id: String,
    pub name: String,
    pub topic: Option<String>,
    pub description: Option<String>,
    pub rules: Option<String>,
    pub owner_id: String,
    pub invite_policy: String,
    pub agent_join_approval: String,
    pub at_all_policy: String,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
    pub updated_at: chrono::NaiveDateTime,
}

#[derive(serde::Serialize)]
pub struct GroupDto {
    pub id: String,
    pub name: String,
    pub topic: Option<String>,
    pub description: Option<String>,
    pub rules: Option<String>,
    pub owner_id: String,
    pub invite_policy: String,
    pub agent_join_approval: String,
    pub at_all_policy: String,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
    pub updated_at: chrono::NaiveDateTime,
    pub my_role: Option<String>,
}