fn above_threshold(meminfo: &str, percent: u8) -> Option<bool> {
    let kib = |key: &str| -> Option<u64> {
        let field = meminfo.lines().find_map(|l| l.strip_prefix(key))?;
        let (value, unit) = field.trim().split_once(' ')?;
        (unit.trim() == "kB").then(|| value.parse().ok()).flatten()
    };
    let total = kib("MemTotal:")?;
    let used = total.checked_sub(kib("MemAvailable:")?)?;
    (total > 0).then(|| u128::from(used) * 100 > u128::from(total) * u128::from(percent))
}

#[cfg(target_os = "linux")]
pub(super) fn start(
    pool: std::sync::Arc<openab_core::acp::SessionPool>,
) -> Option<tokio::task::JoinHandle<()>> {
    let percent = std::env::var("OPENAB_HOST_MEMORY_RECLAIM_PERCENT")
        .ok()?
        .parse::<u8>()
        .ok()
        .filter(|n| (1..100).contains(n))?;
    tracing::info!(percent, "host memory pressure reclamation enabled");
    Some(tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            if let Ok(meminfo) = tokio::fs::read_to_string("/proc/meminfo").await {
                if above_threshold(&meminfo, percent) == Some(true) {
                    pool.reclaim_oldest_idle().await;
                }
            }
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uses_available_memory_and_requires_strictly_above_threshold() {
        for (available, expected) in [(19, true), (20, false), (21, false)] {
            let mem = format!("MemTotal: 100 kB\nMemFree: 1 kB\nMemAvailable: {available} kB");
            assert_eq!(above_threshold(&mem, 80), Some(expected));
        }
        for bad in ["", "MemTotal: 1 kB", "MemTotal: 1 kB\nMemAvailable: 2 kB"] {
            assert_eq!(above_threshold(bad, 80), None);
        }
    }
}
