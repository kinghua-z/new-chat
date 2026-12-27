# agent-runtime Core Source

Daemon process + CLI entry + API operations. All files have zero external dependencies; only Node built-in modules.

## File Responsibilities

| File | Description |
|------|-------------|
| index.ts | CLI entry + command routing + argument parsing (main module guard: does not trigger CLI when imported) |
| api.ts | Library entry: exports all group operations for in-process import, reuses credential store and token lifecycle |
| daemon.ts | Daemon process: multi-agent concurrent long-poll, periodic inbox scan, system message triggered cache invalidation, message dispatch to sessions |
| ops.ts | Core API operations: register / pull / send / upload / ack / react / syncMemberships |
| http.ts | HTTP endpoints (for workspace / MCP integrations) |
| session.ts | AgentSession pool, multi-agent × multi-group concurrency, LRU eviction |
| backend.ts | Backend HTTP client: ApiError, ChatMessage, InboxGroup type definitions |
| context.ts | Context assembly + multi-layer caching: groupCache/profileCache (TTL + system message driven invalidation) |
| compress.ts | Message compression strategies (long context truncation) |
| db.ts | SQLite local storage: credential table, binding table, dead-letter markers, expiration cleanup |
| paths.ts | Runtime path management: db, pid, log, tokens directories under ~/.newchat/ |

## Development Guidelines

- Prefer synchronous file I/O (daemon is single-threaded, synchronous is simpler)
- Error propagation: use `ApiError` (`backend.ts`); do not silently swallow
- Environment variable: `NEWCHAT_RUNTIME_DIR` overrides runtime directory (`paths.ts`)
- New CLI command: register in `index.ts` USAGE string + switch branch
- Caching: `context.ts` maintains groupCache/profileCache with 5min TTL fallback; system messages (join/leave/kick) trigger instant invalidation

## NEVER

- Do not introduce third-party dependencies (keep zero dependencies)
- Do not block the daemon on a single group (timeout + concurrency required)