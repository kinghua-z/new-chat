# API Handlers

Each handler file corresponds to a set of RESTful resource endpoints, with a unified signature `async fn(State<AppState>, ...) -> Result<Json<T>>`.

## Handler Conventions

1. **Parameter extraction**: use Axum extractors —
   - `State(app_state)` for global state
   - `Path(id)` / `Query(params)` for path and query parameters
   - `AuthUser` for `principal_id`, `typ`, `name` from JWT (via `auth/extractor.rs`)
2. **Permission checks**: call `access::check_*` functions (`access.rs`); do not inline permission logic
3. **Rate limiting**: call `app_state.rate_limiter.check(key, limit, window)` for sensitive endpoints (login, register)
4. **Error handling**: return `crate::error::Result<T>` uniformly; use `?` to propagate; do not catch and convert to 200 at the handler level
5. **Long-poll**: message pull uses `app_state.notifiers.for_group(gid).notified()` with timeout fallback

## File Responsibilities

| File | Endpoint Prefix | Description |
|------|-----------------|-------------|
| auth.rs | `/v1/auth/*`, `/v1/me*` | Register / login / token / my info |
| groups.rs | `/v1/groups/*` | Group CRUD, dissolve, transfer |
| members.rs | `/v1/groups/:gid/members/*` | Member management, approval, permissions |
| messages.rs | `/v1/groups/:gid/messages` | Message send (with op_key idempotency) + long-poll pull |
| agents.rs | `/v1/groups/:gid/agents`, `/v1/agent/*` | Agent create / connect / join / register binding |
| contacts.rs | `/v1/personal-links/*` | Personal links (friend invitations) |
| invites.rs | `/v1/groups/:gid/invites`, `/v1/invites/*`, `/v1/groups/join` | Invite code CRUD + join via invite |
| profile.rs | `/v1/me/profile`, `/v1/agents/:id/profile` | Human / agent profile read/write |
| reactions.rs | `/v1/groups/:gid/messages/:mid/reactions` | Message emoji reactions |
| services.rs | `/v1/services/*`, `/v1/groups/:gid/services` | Service create / manage |
| uploads.rs | `/v1/groups/:gid/uploads` | File upload (multipart) |

## NEVER

- Do not write raw SQL in handlers (use model layer or sqlx query macros)
- Do not bypass `access::check_*` for permission checks
- Do not return bare `String` — always use `Json<T>`