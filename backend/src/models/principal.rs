pub const PRINCIPAL_COLS: &str = "id, typ, name, password_hash";

#[derive(sqlx::FromRow)]
pub struct PrincipalRow {
    pub id: String,
    pub typ: String,
    pub name: String,
    pub password_hash: Option<String>,
}