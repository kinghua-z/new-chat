use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use axum::extract::{ConnectInfo, FromRef, FromRequestParts};
use axum::http::request::Parts;
use tokio::sync::Mutex;

use crate::error::{ApiError, Result};
use crate::state::AppState;

/// key 数量的默认上限（单实例内），用于防住"轮换 IP / 伪造 key"导致的内存增长。
pub const DEFAULT_MAX_KEYS: usize = 100_000;

/// 内存滑动窗口限流器。
///
/// 单实例有效（与 `state::Notifiers` 的假设一致）；多实例部署需换成 Redis 等集中式限流。
/// 使用 `tokio::sync::Mutex` 以便在 async 上下文中安全地跨 `await` 点持锁，
/// 避免 `std::sync::MutexGuard` 被错误地跨线程 Send。
///
/// 内存有界：key 数量超过 `max_keys` 时先回收过期桶，再按插入顺序淘汰，配合
/// `sweep()` 定期清理，长期运行不会随访问过的 key 数量无界增长。
#[derive(Clone)]
pub struct RateLimiter {
    inner: Arc<Mutex<Inner>>,
    max_keys: usize,
}

#[derive(Default)]
struct Inner {
    /// key -> 窗口内的请求时间戳（按写入顺序，升序）
    buckets: HashMap<String, Vec<Instant>>,
    /// key 的插入顺序，用于容量满时近似 FIFO 淘汰；与 buckets 可能短暂不一致，取用时校验。
    order: VecDeque<String>,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_KEYS)
    }
}

impl RateLimiter {
    pub fn new(max_keys: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner::default())),
            max_keys: max_keys.max(1),
        }
    }

    /// 判断 `key` 在 `window` 内是否超过 `limit` 次；未超过则记录本次并返回 true。
    /// `limit == 0` 表示不限流。
    pub async fn allow(&self, key: &str, limit: u32, window: Duration) -> bool {
        if limit == 0 {
            return true;
        }
        let now = Instant::now();
        let mut inner = self.inner.lock().await;

        if !inner.buckets.contains_key(key) {
            inner.make_room(self.max_keys, window, now);
            inner.buckets.insert(key.to_string(), Vec::new());
            inner.order.push_back(key.to_string());
        }

        let times = inner
            .buckets
            .get_mut(key)
            .expect("just guaranteed to exist");
        times.retain(|t| now.saturating_duration_since(*t) < window);
        if times.len() as u32 >= limit {
            return false;
        }
        times.push(now);
        true
    }

    /// `allow` 的 429 封装：超限时返回 `ApiError::TooManyRequests(message)`。
    pub async fn enforce(
        &self,
        key: &str,
        limit: u32,
        window: Duration,
        message: &str,
    ) -> Result<()> {
        if self.allow(key, limit, window).await {
            Ok(())
        } else {
            Err(ApiError::TooManyRequests(message.to_string()))
        }
    }

    /// 清理窗口内无任何请求的 key。由后台任务定期调用，保证空闲后内存回落。
    pub async fn sweep(&self, window: Duration) {
        let now = Instant::now();
        let mut inner = self.inner.lock().await;
        inner.buckets.retain(|_, times| {
            times.retain(|t| now.saturating_duration_since(*t) < window);
            !times.is_empty()
        });
        // 重建插入顺序，顺带丢掉 buckets 中已不存在的占位
        inner.order = inner.buckets.keys().cloned().collect();
    }
}

impl Inner {
    /// 为新 key 腾出空间：先回收所有过期桶；仍达到上限时按插入顺序淘汰最老的 key。
    fn make_room(&mut self, max_keys: usize, window: Duration, now: Instant) {
        if self.buckets.len() < max_keys {
            return;
        }
        self.buckets.retain(|_, times| {
            times
                .last()
                .is_some_and(|t| now.saturating_duration_since(*t) < window)
        });
        while self.buckets.len() >= max_keys {
            match self.order.pop_front() {
                // order 中可能有已被淘汰的占位，跳过直到真正删掉一个桶
                Some(k) => {
                    if self.buckets.remove(&k).is_some() {
                        break;
                    }
                }
                None => break,
            }
        }
    }
}

/// 客户端 IP：默认只取 socket 对端地址；只有显式开启 `TRUST_PROXY`（部署在可信
/// 反向代理之后）时才优先采用 `X-Forwarded-For` 首个 / `X-Real-IP`，否则客户端
/// 可以自填这两个头伪造 IP 绕过按 IP 的限流。都拿不到时返回 "unknown"。
#[derive(Clone, Debug)]
pub struct ClientIp(pub String);

#[async_trait]
impl<S> FromRequestParts<S> for ClientIp
where
    AppState: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> std::result::Result<Self, Self::Rejection> {
        let trust_proxy = AppState::from_ref(state).config.trust_proxy;
        let ip = if trust_proxy {
            forwarded_ip(parts).or_else(|| peer_ip(parts))
        } else {
            peer_ip(parts)
        }
        .unwrap_or_else(|| "unknown".to_string());
        Ok(ClientIp(ip))
    }
}

fn peer_ip(parts: &Parts) -> Option<String> {
    parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip().to_string())
}

fn forwarded_ip(parts: &Parts) -> Option<String> {
    if let Some(v) = parts
        .headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
    {
        if let Some(first) = v.split(',').next() {
            let ip = first.trim();
            if !ip.is_empty() {
                return Some(ip.to_string());
            }
        }
    }
    if let Some(v) = parts.headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let ip = v.trim();
        if !ip.is_empty() {
            return Some(ip.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn enforces_limit_within_window() {
        let limiter = RateLimiter::new(10);
        let window = Duration::from_secs(60);
        for _ in 0..3 {
            assert!(limiter.allow("k", 3, window).await);
        }
        assert!(!limiter.allow("k", 3, window).await);
        assert!(limiter.enforce("k", 3, window, "too many").await.is_err());
        // limit == 0 表示不限流
        for _ in 0..100 {
            assert!(limiter.allow("unlimited", 0, window).await);
        }
    }

    #[tokio::test]
    async fn separate_keys_do_not_share_quota() {
        let limiter = RateLimiter::new(10);
        let window = Duration::from_secs(60);
        assert!(limiter.allow("a", 1, window).await);
        assert!(!limiter.allow("a", 1, window).await);
        assert!(limiter.allow("b", 1, window).await);
    }

    #[tokio::test]
    async fn window_expiry_frees_slot() {
        let limiter = RateLimiter::new(10);
        let window = Duration::from_millis(50);
        assert!(limiter.allow("k", 1, window).await);
        assert!(!limiter.allow("k", 1, window).await);
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert!(limiter.allow("k", 1, window).await);
    }

    #[tokio::test]
    async fn capacity_is_bounded_and_evicts_oldest_key() {
        let limiter = RateLimiter::new(2);
        let window = Duration::from_secs(60);
        assert!(limiter.allow("a", 1, window).await);
        assert!(limiter.allow("b", 1, window).await);
        // 第三个 key 触发淘汰，容量不超上限
        assert!(limiter.allow("c", 1, window).await);
        {
            let inner = limiter.inner.lock().await;
            assert!(inner.buckets.len() <= 2);
            assert!(!inner.buckets.contains_key("a"), "最老的 key 应被淘汰");
        }
        // 被淘汰后重新出现的 key 视为新 key，重新计数
        assert!(limiter.allow("a", 1, window).await);
    }

    #[tokio::test]
    async fn sweep_removes_idle_keys() {
        let limiter = RateLimiter::new(10);
        let window = Duration::from_millis(30);
        assert!(limiter.allow("k", 5, window).await);
        tokio::time::sleep(Duration::from_millis(60)).await;
        limiter.sweep(window).await;
        let inner = limiter.inner.lock().await;
        assert!(inner.buckets.is_empty());
        assert!(inner.order.is_empty());
    }
}