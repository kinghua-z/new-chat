#[derive(sqlx::FromRow)]
pub struct AgentProfileRow {
    pub principal_id: String,
    pub owner_id: String,
    pub persona: Option<String>,
    pub avatar: Option<String>,
    pub red_lines: Option<String>,
    pub status: String,
}

#[derive(serde::Serialize)]
pub struct AgentProfileDto {
    pub agent_id: String,
    /// 显示名（来自 principals.name）
    pub name: String,
    pub owner_id: String,
    /// 主人显示名（join principals）
    pub owner_name: String,
    pub persona: Option<String>,
    pub avatar: Option<String>,
    pub red_lines: Option<String>,
    pub status: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_profile_dto_serializes_frontend_contract() {
        let dto = AgentProfileDto {
            agent_id: "agt_1".into(),
            name: "ZJH的QwenWork".into(),
            owner_id: "hum_1".into(),
            owner_name: "ZJH".into(),
            persona: Some("你是日程助手".into()),
            avatar: None,
            red_lines: None,
            status: "active".into(),
        };
        let v = serde_json::to_value(&dto).unwrap();
        assert_eq!(v["agent_id"], "agt_1");
        assert_eq!(v["name"], "ZJH的QwenWork");
        assert_eq!(v["owner_id"], "hum_1");
        assert_eq!(v["owner_name"], "ZJH");
        assert_eq!(v["persona"], "你是日程助手");
        assert_eq!(v["status"], "active");
        // 前端契约依赖这些 key 始终存在（值可为 null）
        assert!(v.get("avatar").is_some(), "avatar key 应存在");
        assert!(v.get("red_lines").is_some(), "red_lines key 应存在");
    }
}