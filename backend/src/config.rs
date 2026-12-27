use std::env;

use crate::rate_limit;

/// Fallback JWT secret used when JWT_SECRET env is not set — for development only.
pub const DEFAULT_JWT_SECRET: &str = "change-me-to-a-long-random-secret";

#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub jwt_secret: String,
    pub server_addr: String,
    pub public_base_url: String,
    pub upload_dir: String,
    /// Upper bound for long-poll `hold_ms` on GET /v1/groups/:gid/messages.
    pub max_hold_ms: u64,
    /// "open" | "invite_only" — 注册是否要求邀请码。
    pub registration_mode: String,
    /// 登录接口每个窗口（rate_limit_window_secs）每 IP 允许的最大次数，0 = 不限流。
    pub login_rate_limit: u32,
    /// 注册接口每个窗口每 IP 允许的最大次数，0 = 不限流。
    pub register_rate_limit: u32,
    /// 限流滑动窗口秒数。
    pub rate_limit_window_secs: u64,
    /// 凭证/token 类接口（换发 token、用邀请码/配对码/个人链接加入）每个窗口每 IP 允许的次数，0 = 不限流。
    pub token_rate_limit: u32,
    /// 好友请求每个窗口每发起人允许的次数，0 = 不限流。
    pub friend_request_rate_limit: u32,
    /// 限流器最多保留的 key 数量，防止轮换 IP 导致内存无界增长。
    pub rate_limit_max_keys: usize,
    /// 是否部署在可信反向代理之后。为 true 时才信任 X-Forwarded-For / X-Real-IP；
    /// 否则只取 socket 对端 IP（防止客户端自填头伪造 IP 绕过限流）。
    pub trust_proxy: bool,
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            database_url: env::var("DATABASE_URL")
                .expect("DATABASE_URL must be set"),
            jwt_secret: env::var("JWT_SECRET")
                .unwrap_or_else(|_| DEFAULT_JWT_SECRET.into()),
            server_addr: env::var("SERVER_ADDR").unwrap_or_else(|_| "0.0.0.0:8081".into()),
            public_base_url: env::var("PUBLIC_BASE_URL")
                .unwrap_or_else(|_| "http://localhost:8081".into()),
            upload_dir: env::var("UPLOAD_DIR")
                .unwrap_or_else(|_| "./data/uploads".into()),
            max_hold_ms: env::var("MAX_HOLD_MS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(60_000),
            registration_mode: env::var("REGISTRATION_MODE")
                .unwrap_or_else(|_| "invite_only".into()),
            login_rate_limit: env::var("LOGIN_RATE_LIMIT")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(10),
            register_rate_limit: env::var("REGISTER_RATE_LIMIT")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(5),
            rate_limit_window_secs: env::var("RATE_LIMIT_WINDOW_SECS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(600),
            token_rate_limit: env::var("TOKEN_RATE_LIMIT")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(20),
            friend_request_rate_limit: env::var("FRIEND_REQUEST_RATE_LIMIT")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(30),
            rate_limit_max_keys: env::var("RATE_LIMIT_MAX_KEYS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(rate_limit::DEFAULT_MAX_KEYS),
            trust_proxy: env::var("TRUST_PROXY")
                .ok()
                .map(|v| {
                    matches!(
                        v.trim().to_ascii_lowercase().as_str(),
                        "1" | "true" | "yes" | "on"
                    )
                })
                .unwrap_or(false),
        }
    }

    /// 是否处于邀请制注册（默认是）。
    pub fn invite_only(&self) -> bool {
        self.registration_mode == "invite_only"
    }
}
