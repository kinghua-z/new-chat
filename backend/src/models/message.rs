pub const MESSAGE_COLS: &str = "id, group_id, seq, author_id, author_name, author_typ, author_platform, kind, content, content_type, mentions, reply_to, created_at";

#[derive(sqlx::FromRow)]
pub struct MessageRow {
    pub id: String,
    pub group_id: String,
    pub seq: i64,
    pub author_id: String,
    pub author_name: Option<String>,
    pub author_typ: Option<String>,
    pub author_platform: Option<String>,
    pub kind: String,
    pub content: String,
    pub content_type: String,
    pub mentions: Option<String>,
    pub reply_to: Option<String>,
    pub created_at: chrono::NaiveDateTime,
}

#[derive(serde::Serialize)]
pub struct AuthorDto {
    pub id: String,
    pub name: String,
    pub typ: String,
    pub platform: Option<String>,
}

#[derive(serde::Serialize)]
pub struct MessageDto {
    pub id: String,
    pub group_id: String,
    pub seq: i64,
    pub author: AuthorDto,
    pub kind: String,
    pub content: String,
    pub content_type: String,
    pub mentions: Option<serde_json::Value>,
    pub reply_to: Option<String>,
    pub reply_to_message: Option<ReplySnippetDto>,
    pub reactions: Vec<ReactionSummaryDto>,
    pub created_at: chrono::NaiveDateTime,
}

/// 消息表情的聚合摘要（随消息一起返回）
#[derive(serde::Serialize, Clone)]
pub struct ReactionSummaryDto {
    pub reaction: String,
    pub count: i64,
    /// 当前请求者是否已添加该表情
    pub mine: bool,
    /// 添加者显示名（按添加时间排序）
    pub names: Vec<String>,
    /// 添加者信息（用于展示头像，按添加时间排序）
    pub users: Vec<ReactionUserDto>,
}

/// 表情添加者的展示信息
#[derive(serde::Serialize, Clone)]
pub struct ReactionUserDto {
    pub id: String,
    pub name: String,
    pub typ: String,
    pub platform: Option<String>,
}

/// 被引用消息的摘要（随消息一起返回，避免前端再查）
#[derive(serde::Serialize, Clone)]
pub struct ReplySnippetDto {
    pub id: String,
    pub author_id: String,
    pub author_name: String,
    pub author_typ: String,
    pub content: String,
    pub content_type: String,
}

/// 会话列表用的最新消息摘要
#[derive(serde::Serialize)]
pub struct InboxLastMessageDto {
    pub author_id: String,
    pub author_name: String,
    pub content: String,
    pub content_type: String,
}