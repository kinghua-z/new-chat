//! 按域拆分的模型定义：各域模块同时承载其 DB 行结构（sqlx::FromRow）与 API DTO，
//! 以及与之对应的 SQL 列清单常量。此处统一重导出，保持 `crate::models::*` 的调用方兼容。

mod agent;
mod contact;
mod group;
mod invite;
mod member;
mod message;
mod principal;
mod service;

pub use agent::{AgentProfileDto, AgentProfileRow};
pub use contact::{ContactDto, ContactRow, FriendRequestDto, FriendRequestRow};
pub use group::{GroupDto, GroupRow, GROUP_COLS};
pub use invite::{InviteDto, InviteRow, RegistrationInviteDto, RegistrationInviteRow};
pub use member::{MemberDto, MemberRow, MEMBER_COLS};
pub use message::{
    AuthorDto, InboxLastMessageDto, MessageDto, MessageRow, ReactionSummaryDto, ReactionUserDto,
    ReplySnippetDto, MESSAGE_COLS,
};
pub use principal::{PrincipalRow, PRINCIPAL_COLS};
pub use service::{ServiceProfileDto, ServiceProfileRow};