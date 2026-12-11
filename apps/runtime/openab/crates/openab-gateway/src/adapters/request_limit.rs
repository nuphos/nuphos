//! Login throttling for the runtime console.

use axum::http::HeaderMap;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// Fixed-window attempt counter, per key and overall.
pub struct RateLimiter {
    per_key: u32,
    global: u32,
    window: Duration,
    state: Mutex<(Instant, u32, HashMap<String, u32>)>,
}

impl RateLimiter {
    pub fn new(per_key: u32, global: u32, window: Duration) -> Self {
        Self {
            per_key,
            global,
            window,
            state: Mutex::new((Instant::now(), 0, HashMap::new())),
        }
    }

    /// Count one attempt from `key`; `false` once either budget is spent for this window.
    pub fn allow(&self, key: &str) -> bool {
        let mut state = self.state.lock();
        let (started, total, per_key) = &mut *state;
        if started.elapsed() >= self.window {
            *started = Instant::now();
            *total = 0;
            per_key.clear();
        }
        let count = per_key.entry(key.to_string()).or_insert(0);
        if *total >= self.global || *count >= self.per_key {
            return false;
        }
        *total += 1;
        *count += 1;
        true
    }
}

/// The first `X-Forwarded-For` hop, else `X-Real-IP`. Only a rate-limit key: a spoofed
/// value can only move the sender into a different bucket of the same global budget.
pub fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .or_else(|| headers.get("x-real-ip").and_then(|v| v.to_str().ok()))
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "direct".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_limiter_caps_each_key_and_the_total() {
        let limiter = RateLimiter::new(2, 3, Duration::from_secs(60));
        assert!(limiter.allow("a") && limiter.allow("a"));
        assert!(!limiter.allow("a"));
        assert!(limiter.allow("b"));
        assert!(!limiter.allow("c"), "the global budget is spent");
    }
}
