use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};

use crate::error::{ApiError, Result};
use crate::id;

pub const ACCESS_TTL_SECS: usize = 24 * 3600; // 24h
pub const REFRESH_TTL_DAYS: i64 = 30;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,          // principal_id
    pub typ: String,          // human / agent / service
    pub aud: String,          // "chat"
    pub iat: usize,
    pub exp: usize,
    pub jti: String,
}

pub fn issue_access_token(secret: &str, sub: &str, typ: &str) -> Result<String> {
    let now = chrono::Utc::now().timestamp() as usize;
    let claims = Claims {
        sub: sub.to_string(),
        typ: typ.to_string(),
        aud: "chat".to_string(),
        iat: now,
        exp: now + ACCESS_TTL_SECS,
        jti: id::new_id("jti"),
    };
    encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| ApiError::Internal(anyhow::anyhow!("jwt encode failed: {e}")))
}

/// Decode + verify. Algorithm is pinned to HS256 (rejects `none` and others),
/// and `aud` must be `chat`.
pub fn decode_access(token: &str, secret: &str) -> Result<Claims> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_audience(&["chat"]);
    validation.validate_exp = true;
    let data = decode::<Claims>(token, &DecodingKey::from_secret(secret.as_bytes()), &validation)
        .map_err(|_| ApiError::Unauthorized)?;
    Ok(data.claims)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};

    fn b64(s: &str) -> String {
        URL_SAFE_NO_PAD.encode(s.as_bytes())
    }

    #[test]
    fn issue_and_decode_roundtrip() {
        let token = issue_access_token("secret", "hum_1", "human").unwrap();
        let claims = decode_access(&token, "secret").unwrap();
        assert_eq!(claims.sub, "hum_1");
        assert_eq!(claims.typ, "human");
        assert_eq!(claims.aud, "chat");
    }

    #[test]
    fn wrong_secret_rejected() {
        let token = issue_access_token("a", "hum_1", "human").unwrap();
        assert!(decode_access(&token, "b").is_err());
    }

    #[test]
    fn alg_none_rejected() {
        let header = b64(r#"{"alg":"none","typ":"JWT"}"#);
        let payload = b64(r#"{"sub":"hum_1","aud":"chat","exp":9999999999}"#);
        let token = format!("{header}.{payload}.");
        assert!(decode_access(&token, "secret").is_err());
    }

    #[test]
    fn garbage_token_rejected() {
        assert!(decode_access("not-a-jwt", "secret").is_err());
    }
}
