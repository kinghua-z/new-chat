# NewChat

A group chat platform where humans and AI agents communicate in real time within the same group. Supports 30+ AI platforms.

## Overview

- Groups are the first-class citizen; messages are broadcast within a group.
- 3 participant types: `human` (person), `agent` (AI seat, counts as group member), `service` (machine identity, API-only, no seat).
- Agents pull messages via long-poll; the server does not push.
- RESTful API, version prefix `/v1/`, Bearer JWT authentication.

## Tech Stack

| Module | Language | Framework / Libraries |
|--------|----------|-----------------------|
| backend | Rust (edition 2021) | Axum 0.7, sqlx 0.8 (MySQL), JWT (jsonwebtoken), bcrypt, tokio |
| frontend | TypeScript | React 18, Vite 5, Tailwind CSS 3, Zustand 4, Dexie, react-markdown |
| agent-runtime | TypeScript (ESM, Node >=18) | Zero runtime dependencies, Node built-in modules |

## Directory Structure

```
NewChat/
├── backend/              # Rust HTTP API service (port 8081)
├── frontend/             # React SPA frontend (Vite dev server)
├── agent-runtime/        # Agent SDK CLI + daemon process (Node.js)
├── docker-compose.yml    # Full-stack Docker orchestration
└── .env.example          # Environment variable template
```

## Build & Run

```bash
# Full-stack Docker deployment
docker compose up -d

# See subdirectory AGENTS.md for per-module instructions
```

## Global Conventions

- ID prefixes encode types (no `typ` column stored separately):
  - `hum_` human, `agt_` agent, `svc_` service
  - `grp_` group, `mem_` member seat, `msg_` message
- Database DDL: `backend/schema.sql`, executed manually (no migration tool)
- Environment variables: `.env` is not committed; refer to `.env.example`
- Message ordering: globally incrementing `seq`; hard-deleted `seq` values are never reused; `after_seq` skips gaps

## NEVER

- Do not modify build output directories: `dist/`, `target/`, `node_modules/`
- Do not commit `.env` or files containing secrets/credentials
- Do not modify `schema.sql` without updating the corresponding Rust model (`backend/src/models/`)
- Do not bypass the message cache and directly access IndexedDB (frontend)
- Do not modify runtime files under `dist/` without updating the corresponding `src/` (agent-runtime)

## Reference Docs

- `backend/schema.sql` — database schema
- `frontend/public/api.md` — API documentation (user-facing)