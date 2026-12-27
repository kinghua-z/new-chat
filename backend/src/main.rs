mod access;
mod auth;
mod config;
mod error;
mod handlers;
mod id;
mod models;
mod name_cache;
mod rate_limit;
mod routes;
mod state;

use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tower_http=debug".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = config::Config::from_env();

    // 安全检查：生产环境下使用默认 JWT 密钥时打印警告
    if config.jwt_secret == config::DEFAULT_JWT_SECRET {
        tracing::warn!(
            "JWT_SECRET is set to the default value. \
             Set JWT_SECRET to a long random string in production."
        );
    }

    tokio::fs::create_dir_all(&config.upload_dir).await?;
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(30)
        .connect(&config.database_url)
        .await?;

    let rate_limiter = rate_limit::RateLimiter::new(config.rate_limit_max_keys);
    let rate_limit_window = std::time::Duration::from_secs(config.rate_limit_window_secs);
    let state = state::AppState {
        pool,
        config,
        notifiers: Default::default(),
        agent_notifiers: Default::default(),
        rate_limiter,
        name_cache: name_cache::NameCache::new(std::time::Duration::from_secs(30)),
    };

    // 定期回收限流器里的过期 key，避免长期运行时内存随访问过的 key 数量增长。
    {
        let limiter = state.rate_limiter.clone();
        let interval = rate_limit_window
            .min(std::time::Duration::from_secs(60))
            .max(std::time::Duration::from_secs(1));
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(interval);
            tick.tick().await; // interval 首次立即就绪，先消费掉
            loop {
                tick.tick().await;
                limiter.sweep(rate_limit_window).await;
            }
        });
    }

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let app = routes::api_routes(state.clone())
        .layer(cors)
        .layer(TraceLayer::new_for_http());

    let addr = state.config.server_addr.clone();
    tracing::info!("listening on {addr}");
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}
