# State Management

Zustand global state, split by domain into independent stores.

## Store List

| File | Store | Persistence | Description |
|------|-------|-------------|-------------|
| auth.ts | `useAuth` | localStorage (token + baseUrl) | Auth state: login / register / token refresh / logout |
| messageCache.ts | — | IndexedDB (Dexie) | Message local cache, isolated by `(baseUrl, group_id)` |
| inboxCache.ts | — | IndexedDB (Dexie) | Group list + unread count cache |

## Conventions

1. **Store splitting**: split by domain; do not use a single monolithic store
2. **Actions**: async operations (fetch) are defined in store actions; components only call actions
3. **Persistence**: tokens stored in localStorage; message data uses Dexie IndexedDB
4. **Cache degradation**: when IndexedDB is unavailable (e.g. private browsing), `messageCache` falls back to network-only mode
5. **Testing**: core store logic has corresponding `.test.ts` files

## messageCache Key Parameters

- `MAX_PER_GROUP = 500` — max 500 messages cached per group
- Incremental sync: pull new messages based on `latest_seq` cursor
- LRU eviction: oldest messages are deleted when the limit is exceeded

## NEVER

- Do not access IndexedDB directly from components (use store wrappers)
- Do not store tokens in IndexedDB (use localStorage only)
- Do not modify store files without updating the corresponding `.test.ts`