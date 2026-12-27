# Backend Core Source

Application entry point, configuration, routes, middleware, infrastructure. Subdirectories have their own AGENTS.md.

## File Responsibilities

| File | Description |
|------|-------------|
| main.rs | Entry: initialize tracing subscriber, DB pool, routes; binds to 0.0.0.0:8081 |
| routes.rs | All `/v1/` API route registration; add new APIs here |
| state.rs | `AppState`: DB pool + group Notifiers + agent Notifiers + RateLimiter + NameCache |
| config.rs | Environment variables → `Config` struct: database_url, jwt_secret, max_hold_ms, rate_limit, etc. |
| error.rs | `AppError` + `ApiError` + `Result<T>`, unified JSON error response `{ code, message }` |
| access.rs | Permission check functions: check_can_send, check_can_manage, etc. |
| rate_limit.rs | Sliding window rate limiter with key cap to prevent unbounded memory growth |
| name_cache.rs | Principal name local cache (HashMap + TTL), avoids DB lookup on every message |
| id.rs | ID generation + prefix utility functions |

## Development Guidelines

- New API: handler → register in routes.rs → add check function in access.rs if needed
- New config: add field in config.rs + `from_env()` read → add env var in docker-compose.yml
- Error handling: use `?` to propagate `AppError`; do not catch and convert to 200 in middleware
- Regex: use `std::sync::LazyLock` to avoid repeated compilation

## NEVER

- Do not bypass access.rs for permission checks
- Do not hardcode config values; use config.rs
- Do not write raw SQL in handler layer