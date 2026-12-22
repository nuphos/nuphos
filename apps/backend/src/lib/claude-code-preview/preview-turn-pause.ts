// The run-side half of a blocking decision: while a Claude Code turn is
// parked inside an MCP tool, the desktop expects the SSE stream to END (that
// is what triggers its client-tool phase and its approve/deny resume POST)
// and then re-attaches on a NEW streamId. This watcher tells the seam when to
// close the current run and which stream to adopt for the continuation.
import { listPendingPreviewWaits, takePreviewDecision } from './decision-waiter'
import { listedOwnCards } from './own-card-waits'

import type { PreviewDecision, PreviewWait } from './decision-waiter'

export type PreviewPauseWatcher = {
  userId: string
  sessionId: string
  signal: AbortSignal
  onPause: (wait: PreviewWait) => void | Promise<void>
  onResume: (wait: PreviewWait, decision: PreviewDecision) => void | Promise<void>
  pollMs?: number
}

const DEFAULT_POLL_MS = 500

/**
 * Polls the wait store for the turn's lifetime. Each new wait fires `onPause`
 * once; its decision fires `onResume` once. Resolves when the signal aborts.
 */
export async function watchPreviewTurnPauses(watcher: PreviewPauseWatcher): Promise<void> {
  const pollMs = watcher.pollMs ?? DEFAULT_POLL_MS
  const seen = new Map<string, PreviewWait>()
  const resolved = new Set<string>()
  const startedAt = Date.now()

  while (!watcher.signal.aborted) {
    try {
      const pending = await listPendingPreviewWaits(watcher.userId, watcher.sessionId)
      // A Nuphos card answered since the last look is no longer pending, but stays listed until it
      // returns. One from before this turn belongs to a turn that is over.
      const cards = (await listedOwnCards(watcher.userId, watcher.sessionId)).filter(
        (card) => card.createdAt >= startedAt,
      )

      for (const wait of [...pending, ...cards]) {
        if (seen.has(wait.waitId)) continue
        seen.set(wait.waitId, wait)
        // The turn stays live while a runtime or a Nuphos tool asks: only the answer moves it.
        if (wait.kind !== 'agent-permission') await watcher.onPause(wait)
      }
      for (const [waitId, wait] of seen) {
        if (resolved.has(waitId)) continue
        const decision = await takePreviewDecision(watcher.userId, watcher.sessionId, waitId)

        if (!decision) continue
        resolved.add(waitId)
        await watcher.onResume(wait, decision)
      }
    } catch {
      // Store hiccups are transient; the next tick retries.
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
