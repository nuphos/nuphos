//! The exit status a shell command's thread hands to its supervisor (`shell.rs`).
//!
//! The supervisor waits on it in `POLL` ticks to stream output and check limits, but returns as
//! soon as the status is set, so a command that ends in 2 ms is not reported 50 ms later. It has
//! no ios_system dependency, so the host tests cover it.

use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::PoisonError;
use std::time::Duration;

#[derive(Default)]
pub struct ExitStatus {
    code: Mutex<Option<i32>>,
    set: Condvar,
}

impl ExitStatus {
    /// Records the exit status and wakes the waiting supervisor.
    pub fn set(&self, code: i32) {
        *self.code.lock().unwrap_or_else(PoisonError::into_inner) = Some(code);
        self.set.notify_all();
    }

    /// The exit status once it is set, waiting at most `timeout`; `None` while the command runs.
    pub fn wait(&self, timeout: Duration) -> Option<i32> {
        let code = self.code.lock().unwrap_or_else(PoisonError::into_inner);
        *self
            .set
            .wait_timeout_while(code, timeout, |code| code.is_none())
            .unwrap_or_else(PoisonError::into_inner)
            .0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;

    /// The supervisor's tick in `shell.rs`.
    const POLL: Duration = Duration::from_millis(50);

    #[test]
    fn a_status_set_while_waiting_ends_the_wait_at_once() {
        // Each run: the status is set 2 ms into the wait. Waking on the next 50 ms tick instead
        // of at once would put every run near 50 ms.
        let mut late = Vec::new();
        for _ in 0..10 {
            let status = Arc::new(ExitStatus::default());
            let setter = status.clone();
            let thread = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(2));
                let at = Instant::now();
                setter.set(0);
                at
            });
            assert_eq!(status.wait(POLL), Some(0));
            let returned = Instant::now();
            late.push(returned.saturating_duration_since(thread.join().unwrap()));
        }
        late.sort();
        assert!(late[late.len() / 2] < Duration::from_millis(25), "wake-up delays: {late:?}");
    }

    #[test]
    fn a_status_set_before_the_wait_returns_at_once() {
        let status = ExitStatus::default();
        status.set(3);
        let start = Instant::now();
        assert_eq!(status.wait(POLL), Some(3));
        assert!(start.elapsed() < Duration::from_millis(25), "{:?}", start.elapsed());
    }

    #[test]
    fn a_running_command_waits_one_tick() {
        let status = ExitStatus::default();
        let start = Instant::now();
        assert_eq!(status.wait(POLL), None);
        assert!(start.elapsed() >= POLL, "{:?}", start.elapsed());
    }
}
