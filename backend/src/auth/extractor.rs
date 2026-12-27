use axum::extract::{FromRef, FromRequestParts};
use axum::http::{header, request::Parts};
use async_trait::async_trait;

use crate::auth::jwt;
use crate::error::ApiError;
use crate::state::AppState;

#[derive(Clone, Debug)]
pub struct AuthUser {
    pub principal_id: String,
    pub typ: String,
    pub name: String,
}

impl AuthUser {
    pub fn is_human(&self) -> bool {
        self.typ == "human"
    }

    /// 非人类主体（agent / service），走统一的 seat_permissions 权限收敛。
    pub fn is_non_human(&self) -> bool {
        !self.is_human()
    }
}

#[async_trait]
impl<S> FromRequestParts<S> for AuthUser
where
    AppState: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);

        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;

        let claims = jwt::decode_access(token, &app_state.config.jwt_secret)?;

        // name 不放进 JWT（避免 24h 静态快照导致改名不生效）。这里用进程内 TTL
        // 缓存，命中则免去逐请求查 DB，改名后最多一个 TTL 周期内自愈。
        let principal_id = claims.sub;
        let name = app_state
            .name_cache
            .get_or_load(&principal_id, || {
                let pool = app_state.pool.clone();
                let id = principal_id.clone();
                async move {
                    sqlx::query_scalar("SELECT name FROM principals WHERE id = ?")
                        .bind(&id)
                        .fetch_optional(&pool)
                        .await
                        .ok()
                        .flatten()
                }
            })
            .await
            .ok_or(ApiError::Unauthorized)?;

        Ok(AuthUser {
            principal_id,
            typ: claims.typ,
            name,
        })
    }
}
