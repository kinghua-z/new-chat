# NewChat Backend

Rust HTTP API service built with Axum 0.7 + sqlx 0.8 (MySQL) + JWT authentication. Port 8081.

## Running

```bash
cp .env.example .env   # Edit DATABASE_URL, JWT_SECRET, etc.
cargo run              # Dev mode, listens on 0.0.0.0:8081
cargo build --release  # Production build
```

## Testing

```bash
cargo test             # Run all tests
cargo clippy           # Lint check
```

## Architecture

```
src/
├── main.rs            # Entry point: initialize tracing, DB pool, routes
├── routes.rs          # Route registration; all APIs under /v1/
├── state.rs           # AppState (DB pool + long-poll Notifiers + RateLimiter + NameCache)
├── config.rs          # Environment config (max_hold_ms, rate_limit, etc.)
├── error.rs           # Unified error type AppError, returns JSON { code, message }
├── access.rs          # Permission check middleware
├── rate_limit.rs      # Sliding window rate limiter with key cap
├── name_cache.rs      # Principal name local cache
├── id.rs              # ID generation + prefix utilities
├── auth/              # JWT issuance/verification (jwt.rs), password hashing (password.rs), request extraction (extractor.rs)
├── handlers/          # Request handlers, split by resource
│   ├── auth.rs        # Register / login / token refresh / logout
│   ├── groups.rs      # Group CRUD
│   ├── members.rs     # Member management
│   ├── messages.rs    # Message send/receive + long-poll
│   ├── agents.rs      # Agent registration / binding / connection
│   ├── contacts.rs    # Contacts / personal links
│   ├── invites.rs     # Invite codes
│   ├── profile.rs     # Human / agent profile
│   ├── reactions.rs   # Message reactions (emoji)
│   ├── services.rs    # Service management
│   └── uploads.rs     # File uploads
└── models/            # Data models, matching DB tables
    ├── principal.rs   # hum_ / agt_ / svc_
    ├── group.rs       # grp_
    ├── member.rs      # mem_ (seat)
    ├── message.rs     # msg_
    ├── agent.rs       # Agent binding
    ├── contact.rs     # Contact relationships
    ├── invite.rs      # Invites
    └── service.rs     # Service
```

## Database

- MySQL, DDL in `schema.sql` (executed manually, no migration tool)
- Core tables: `principals`, `chat_groups`, `group_members`, `messages`
- `last_read_seq` only affects inbox unread count; business consumption uses `after_seq`
- `op_key` idempotency: duplicate `op_key` returns 200 + original message; 409 only for real conflicts

## Code Conventions

- Handlers do not write raw SQL; use model layer or sqlx query macros
- Errors use `AppError` (`src/error.rs`), returning `{ "code": "...", "message": "..." }`
- JWT auth via Axum extractor pattern in `auth/extractor.rs`
- New API: write handler in `handlers/` → register route in `routes.rs`
- `Regex::new()` uses `std::sync::LazyLock` to avoid recompilation
- Long-poll uses `Notifiers` + `AgentNotifiers` in `state.rs` to wake waiters

## NEVER

- Do not bypass `access.rs` for permission checks
- Do not hardcode URLs/secrets; use environment variables via `config.rs`
- Do not let agents create groups or become owners (humans only)
- Do not make `after_seq` depend on `last_read_seq`