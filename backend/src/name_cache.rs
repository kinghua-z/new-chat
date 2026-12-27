use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::Mutex;

/// 进程内 TTL 缓存，用于缓存 principal 的显示名，避免每个请求都查一次
/// `principals.name`。名字变更少见，短 TTL 足以在「改名」后快速自愈，
/// 且不牺牲逐请求的 DB 往返。
#[derive(Clone)]
pub struct NameCache {
    inner: Arc<Mutex<HashMap<String, (String, Instant)>>>,
    ttl: Duration,
}

impl NameCache {
    pub fn new(ttl: Duration) -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
            ttl,
        }
    }

    /// 命中且未过期则直接返回；否则调用 `load` 回源 DB 并写入缓存。
    /// `load` 只在缓存未命中/过期时执行，`None` 不落缓存（避免负缓存）。
    pub async fn get_or_load<F, Fut>(&self, key: &str, load: F) -> Option<String>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Option<String>>,
    {
        let now = Instant::now();
        {
            let map = self.inner.lock().await;
            if let Some((value, cached_at)) = map.get(key) {
                if now.duration_since(*cached_at) < self.ttl {
                    return Some(value.clone());
                }
            }
        }

        let value = load().await?;
        self.inner
            .lock()
            .await
            .insert(key.to_string(), (value.clone(), Instant::now()));
        Some(value)
    }

    /// 显式失效某个 key（改名等场景主动淘汰）。
    pub async fn invalidate(&self, key: &str) {
        self.inner.lock().await.remove(key);
    }
}