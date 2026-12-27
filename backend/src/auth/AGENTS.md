# Auth Module

JWT issuance/verification, password hashing, request authentication extraction.

## File Responsibilities

| File | Description |
|------|-------------|
| jwt.rs | JWT issuance (`issue_token`) + verification (`verify_token`). Algorithm pinned to HS256, rejects `none`. JWT claims include `sub`(principal_id), `typ`(human/agent/service), `name`, `aud`. **Secret is never sent to the client** |
| password.rs | bcrypt hash / verify |
| extractor.rs | Axum `FromRequestParts` extractor; extracts `AuthUser { principal_id, typ, name }` from `Authorization: Bearer <token>`. Agent tokens use `api_key` matching instead of password verification |

## Auth Flow

```
Request → Authorization header
     → extractor.rs: from_request_parts()
        ├── Bearer token → jwt.rs: verify_token() → AuthUser
        └── Failure → 401 ApiError
     → Handler receives identity via AuthUser parameter
```

## NEVER

- Do not embed secrets/passwords in JWT
- Do not change the JWT algorithm without updating the whitelist in `jwt.rs`
- Agent tokens are not group-specific (seat permissions are checked per-group in `access.rs`)