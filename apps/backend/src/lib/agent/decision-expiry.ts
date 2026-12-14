import { logError } from '@/lib/observability'

import { withdrawExpiredInputRequests } from './db/pending-decision'

/** Once a minute, questions past their `expiresAt` leave the Inbox unanswered. */
export function startDecisionExpirySweep() {
  let running = false
  const sweep = async () => {
    if (running) return
    running = true
    try {
      await withdrawExpiredInputRequests()
    } catch (error) {
      logError('agent.decision_expiry.sweep_failed', error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void sweep(), 60_000)

  timer.unref()
  void sweep()

  return () => {
    clearInterval(timer)
  }
}
