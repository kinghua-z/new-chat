# Data Models

Each file corresponds to a DB entity and contains:
- `*Row` — `sqlx::FromRow` deserializable database row
- `*Dto` — `serde::Serialize` JSON-serializable API response body

## Conventions

1. **Row → Dto**: each `*Row` must provide a `fn to_dto(self, ...) -> *Dto` conversion method
2. **Column name constants**: models involved in `SELECT` should define a `*_COLS: &str` constant (e.g. `MESSAGE_COLS` in `message.rs`) to avoid scattered column names
3. **Option fields**: nullable DB columns use `Option<T>`; the Dto layer decides whether to omit
4. **Time fields**: use `chrono::NaiveDateTime` with sqlx's `chrono` feature

## File Responsibilities

| File | Table | Key Structures |
|------|-------|----------------|
| principal.rs | `principals` | Principal identity (human/agent/service) |
| group.rs | `chat_groups` | Groups |
| member.rs | `group_members` | Member seats + `seat_permissions` |
| message.rs | `messages` | Messages + `AuthorDto` + `MessageDto` |
| agent.rs | `agent_credentials` | Agent credentials/bindings |
| contact.rs | `contacts` | Contact/friend relationships |
| invite.rs | `invites` | Invite codes |
| service.rs | `services` | Service configuration |
| mod.rs | — | Public re-exports |

## NEVER

- Do not leak DB implementation details in Dtos (e.g. `NaiveDateTime` should be converted to ISO 8601 strings)
- Do not change Row field order without updating `*_COLS` constants