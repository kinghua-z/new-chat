# Message Storage Backends

Abstract `MessageStore` interface supporting multiple storage implementations. All operations are synchronous (sync): the daemon is single-threaded, so synchronous I/O keeps calls simple.

## File Responsibilities

| File | Description |
|------|-------------|
| types.ts | `MessageStore` interface definition + `Binding` / `BindingInput` / `Credential` types |
| jsonl.ts | JSONL file storage implementation; one JSON message per line |
| sqlite.ts | SQLite storage implementation (via Node 22+ built-in `node:sqlite`) |

## MessageStore Interface

All storage backends must implement this interface (see `types.ts` for details). Core methods:
- Message CRUD: `putMessage` / `getMessage` / `listMessages`
- Cursor management: `getCursor` / `setCursor` (tracks the largest pulled seq)
- Cleanup: `pruneMessages` (evict old messages when the limit is exceeded)

## Conventions

1. **Synchronous**: all methods return synchronous results (no Promise)
2. **Idempotent writes**: `putMessage` deduplicates by message ID
3. **Error handling**: storage layer errors are thrown upward; callers decide whether to degrade

## NEVER

- Do not make network requests in the storage layer
- Do not access the filesystem directly without going through the `MessageStore` interface