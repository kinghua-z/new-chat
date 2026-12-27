#[derive(sqlx::FromRow)]
pub struct InviteRow {
    pub id: String,
    pub group_id: String,
    pub created_by: String,
    pub target: String,
    pub token: String,
    pub pairing_code: Option<String>,
    pub max_uses: i32,
    pub used_count: i32,
    pub expires_at: Option<chrono::NaiveDateTime>,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
}

#[derive(sqlx::FromRow)]
pub struct RegistrationInviteRow {
    pub id: String,
    pub token: String,
    pub created_by: String,
    pub used_count: i32,
    pub expires_at: Option<chrono::NaiveDateTime>,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
}

#[derive(serde::Serialize)]
pub struct InviteDto {
    pub id: String,
    pub group_id: String,
    pub created_by: String,
    pub target: String,
    pub token: String,
    pub pairing_code: Option<String>,
    pub join_url: String,
    pub max_uses: i32,
    pub used_count: i32,
    pub expires_at: Option<chrono::NaiveDateTime>,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
    /// 附带注册邀请码（仅 human/any 目标；agent 目标为 None）
    pub register_token: Option<String>,
    pub register_url: Option<String>,
}

#[derive(serde::Serialize)]
pub struct RegistrationInviteDto {
    pub id: String,
    pub token: String,
    pub created_by: String,
    pub created_by_name: String,
    pub max_uses: i32,
    pub used_count: i32,
    pub expires_at: Option<chrono::NaiveDateTime>,
    pub status: String,
    pub created_at: chrono::NaiveDateTime,
}