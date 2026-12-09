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
                pool.reclaim_under_host_memory_pressure(&meminfo, percent).await;
            }
        }
    }))
}
