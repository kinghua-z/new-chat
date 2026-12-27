#[derive(sqlx::FromRow)]
pub struct ServiceProfileRow {
    pub principal_id: String,
    pub owner_id: String,
    pub description: Option<String>,
    pub status: String,
}

#[derive(serde::Serialize)]
pub struct ServiceProfileDto {
    pub service_id: String,
    /// 显示名（来自 principals.name）
    pub name: String,
    pub owner_id: String,
    /// 主人显示名（join principals）
    pub owner_name: String,
    pub description: Option<String>,
    pub status: String,
}