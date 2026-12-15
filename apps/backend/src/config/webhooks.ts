import { localStackTimers } from './local-stack-timers'

const FIRST_RETRY_MS = 10_000

// Team webhooks: events POSTed to a team's endpoints. See lib/webhooks/*.
export function webhooksConfig() {
  return {
    // The wait before a failed delivery's first retry; each later retry doubles it, up to an hour.
    // A local stack waits less (see local-stack-timers.ts).
    firstRetryMs: localStackTimers()?.webhookFirstRetryMs ?? FIRST_RETRY_MS,
  }
}
