pub const MEMBER_COLS: &str = "id, group_id, principal_id, role, state, permissions, last_read_seq, created_at";

#[derive(sqlx::FromRow)]
pub struct MemberRow {
    pub id: String,
    pub group_id: String,
    pub principal_id: String,
    pub role: String,
    pub state: String,
    pub permissions: Option<String>,
    pub last_read_seq: i64,
    pub created_at: chrono::NaiveDateTime,
}

#[derive(serde::Serialize)]
pub struct MemberDto {
    pub id: String,
    pub group_id: String,
    pub principal_id: String,
    pub name: String,
    pub typ: String,
    pub platform: Option<String>,
    pub role: String,
    pub state: String,
    pub permissions: Option<serde_json::Value>,
    pub last_read_seq: i64,
    pub created_at: chrono::NaiveDateTime,
}