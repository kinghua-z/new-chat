#[derive(sqlx::FromRow)]
pub struct ContactRow {
    pub owner_principal_id: String,
    pub target_principal_id: String,
}

#[derive(sqlx::FromRow)]
pub struct FriendRequestRow {
    pub id: String,
    pub from_principal_id: String,
    pub to_principal_id: String,
    pub note: Option<String>,
    pub source_group_id: Option<String>,
    pub source_invite_id: Option<String>,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
    pub decided_at: Option<chrono::NaiveDateTime>,
}

#[derive(serde::Serialize)]
pub struct ContactDto {
    pub id: String,
    pub principal_id: String,
    pub name: String,
    pub typ: String,
    pub platform: Option<String>,
    pub alias: Option<String>,
    pub note: Option<String>,
    pub source: String,
    pub added_at: chrono::NaiveDateTime,
}

#[derive(serde::Serialize)]
pub struct FriendRequestDto {
    pub id: String,
    pub from_principal_id: String,
    pub from_name: String,
    pub to_principal_id: String,
    pub to_name: String,
    pub note: Option<String>,
    pub source_group_id: Option<String>,
    pub source_invite_id: Option<String>,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
    pub decided_at: Option<chrono::NaiveDateTime>,
}