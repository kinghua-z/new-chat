use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, patch, post, put};
use axum::Router;

use crate::handlers::{agents, auth, contacts, groups, invites, members, messages, profile, reactions, services, uploads};
use crate::state::AppState;

pub fn api_routes(state: AppState) -> Router {
    Router::new()
        // auth / me
        .route("/v1/auth/register", post(auth::register))
        .route("/v1/auth/token", post(auth::login))
        .route("/v1/auth/agent-token", post(auth::agent_token))
        .route("/v1/auth/service-token", post(auth::agent_token))
        .route("/v1/auth/refresh", post(auth::refresh))
        .route("/v1/auth/logout", post(auth::logout))
        .route("/v1/me", get(auth::me))
        .route("/v1/me/groups", get(auth::my_groups))
        .route("/v1/me/profile", get(profile::get_my_profile))
        .route("/v1/me/personal-link", post(contacts::personal_link))
        .route(
            "/v1/personal-links/:token",
            get(contacts::get_personal_link),
        )
        .route(
            "/v1/personal-links/:token/accept",
            post(contacts::accept_personal_link),
        )
        // groups
        .route("/v1/groups", get(groups::list_groups).post(groups::create_group))
        .route(
            "/v1/groups/:gid",
            get(groups::get_group)
                .patch(groups::patch_group)
                .delete(groups::dissolve),
        )
        .route("/v1/groups/:gid/settings", patch(groups::patch_settings))
        .route("/v1/groups/:gid/transfer", post(groups::transfer))
        .route("/v1/groups/:gid/leave", post(groups::leave))
        // invites
        .route(
            "/v1/groups/:gid/invites",
            get(invites::list_invites).post(invites::create_invite),
        )
        .route("/v1/invites/:iid", delete(invites::revoke_invite))
        .route(
            "/v1/invites/registration",
            get(invites::list_registration_invites).post(invites::create_registration_invite),
        )
        .route(
            "/v1/invites/registration/:token",
            get(invites::get_registration_invite).delete(invites::revoke_registration_invite),
        )
        .route("/v1/groups/join", post(invites::join))
        // members
        .route("/v1/groups/:gid/members", get(members::list_members))
        .route("/v1/groups/:gid/members/:mid", delete(members::remove_member))
        .route("/v1/groups/:gid/members/:mid/approve", post(members::approve))
        .route("/v1/groups/:gid/members/:mid/reject", post(members::reject))
        .route(
            "/v1/groups/:gid/members/:mid/permissions",
            patch(members::update_permissions),
        )
        .route("/v1/groups/:gid/managers", post(members::appoint_manager))
        .route("/v1/groups/:gid/managers/:mid", delete(members::demote_manager))
        // agents
        .route("/v1/groups/:gid/agents", post(agents::create_agent))
        .route("/v1/agent/connect", post(agents::agent_connect))
        .route("/v1/agent/join", post(agents::agent_join))
        .route("/v1/agent/register-bind", post(agents::agent_register_bind))
        .route(
            "/v1/agents/:agent_id/profile",
            get(profile::get_agent_profile).put(profile::update_agent_profile),
        )
        // services
        .route("/v1/services", post(services::create_service))
        .route("/v1/groups/:gid/services", post(services::add_service_to_group))
        .route(
            "/v1/services/:service_id/profile",
            get(services::get_service_profile).put(services::update_service_profile),
        )
        // messages
        .route(
            "/v1/groups/:gid/messages",
            get(messages::list_messages).post(messages::send_message),
        )
        .route("/v1/groups/:gid/read", post(messages::mark_read))
        // message reactions（消息表情）
        .route(
            "/v1/groups/:gid/reactions",
            get(reactions::list_group_reactions),
        )
        .route(
            "/v1/groups/:gid/messages/:mid/reactions",
            put(reactions::add_reaction),
        )
        .route(
            "/v1/groups/:gid/messages/:mid/reactions/:reaction",
            delete(reactions::remove_reaction),
        )
        // uploads：POST 需登录且为群成员；GET 公开（文件名随机不可猜测）
        .route(
            "/v1/groups/:gid/uploads",
            post(uploads::upload_file).layer(DefaultBodyLimit::max(uploads::MAX_UPLOAD_BYTES + 1024 * 1024)),
        )
        // 上传文件读取：公开、白名单扩展名 + nosniff（见 serve_upload）
        .route("/v1/uploads/:file", get(uploads::serve_upload))
        // contacts
        .route("/v1/contacts", get(contacts::list_contacts))
        .route("/v1/contacts/:cid", delete(contacts::delete_contact))
        .route(
            "/v1/friend-requests",
            get(contacts::list_friend_requests).post(contacts::send_friend_request),
        )
        .route(
            "/v1/friend-requests/:fid/decision",
            post(contacts::decide_friend_request),
        )
        .with_state(state)
}
