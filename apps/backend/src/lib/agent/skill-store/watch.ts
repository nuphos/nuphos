/** When a sync gives up on the store, so that the next request starts a fresh one. */
const SYNC_DEADLINE_MS = 60_000

/**
 * Runs one sync under a deadline. A slow one is logged while it is still running, and again
 * when it ends, with how it ended.
 */
export async function watchSync<T>(
  scope: string,
  slowMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const started = Date.now()
  const slow = setTimeout(() => {
    console.warn(`[skills] sync of ${scope} still running after ${String(slowMs)}ms`)
  }, slowMs)
  let outcome = 'failed after'

  try {
    const result = await run(AbortSignal.timeout(SYNC_DEADLINE_MS))

    outcome = 'took'

    return result
  } finally {
    clearTimeout(slow)
    const ms = Date.now() - started

    if (ms > slowMs) console.warn(`[skills] sync of ${scope} ${outcome} ${String(ms)}ms`)
  }
}
