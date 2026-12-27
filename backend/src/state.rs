use std::collections::HashMap;
use std::sync::Arc;

use sqlx::MySqlPool;
use tokio::sync::{Notify, RwLock};

use crate::config::Config;
use crate::name_cache::NameCache;
use crate::rate_limit::RateLimiter;

#[derive(Clone)]
pub struct AppState {
    pub pool: MySqlPool,
    pub config: Config,
    pub notifiers: Notifiers,
    pub agent_notifiers: AgentNotifiers,
    pub rate_limiter: RateLimiter,
    pub name_cache: NameCache,
}

/// Per-group long-poll wake-up registry. One `Notify` per active group;
/// writers call `notify_waiters()` after inserting a message, waiters park
/// on `notified()` (with a periodic DB fallback in case a wake is missed).
///
/// In-memory only: correct for a single backend instance. Multi-instance
/// deployments need a cross-process channel (e.g. Redis pub/sub) instead.
#[derive(Clone, Default)]
pub struct Notifiers {
    inner: Arc<RwLock<HashMap<String, Arc<Notify>>>>,
}

impl Notifiers {
    pub async fn for_group(&self, group_id: &str) -> Arc<Notify> {
        if let Some(n) = self.inner.read().await.get(group_id) {
            return n.clone();
        }
        let mut map = self.inner.write().await;
        map.entry(group_id.to_string())
            .or_insert_with(|| Arc::new(Notify::new()))
            .clone()
    }

    pub async fn notify_group(&self, group_id: &str) {
        if let Some(n) = self.inner.read().await.get(group_id) {
            n.notify_waiters();
        }
    }
}

/// Per-agent long-poll wake-up registry for /v1/me/groups long-poll.
/// Keyed by principal_id; send_message wakes every active agent member
/// of the target group so the agent's /v1/me/groups waiter re-queries.
///
/// In-memory only — same single-instance limitation as Notifiers.
#[derive(Clone, Default)]
pub struct AgentNotifiers {
    inner: Arc<RwLock<HashMap<String, Arc<Notify>>>>,
}

impl AgentNotifiers {
    pub async fn for_agent(&self, principal_id: &str) -> Arc<Notify> {
        if let Some(n) = self.inner.read().await.get(principal_id) {
            return n.clone();
        }
        let mut map = self.inner.write().await;
        map.entry(principal_id.to_string())
            .or_insert_with(|| Arc::new(Notify::new()))
            .clone()
    }

    pub async fn notify_agent(&self, principal_id: &str) {
        if let Some(n) = self.inner.read().await.get(principal_id) {
            n.notify_waiters();
        }
    }
}
