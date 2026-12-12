import { bool, boundedInt, optional } from './env'

const FIRST_RETRY_MS = 10_000
const FIRST_RETRY_BOUNDS = { min: 500, max: FIRST_RETRY_MS }

// Team webhooks: events POSTed to a team's endpoints. See lib/webhooks/*.
export function webhooksConfig() {
  // Set by deploy/compose, `bun run dev` and the e2e stack. Never applies to production backends.
  const localStack = optional('NODE_ENV') !== 'production' && bool('NUPHOS_LOCAL_STACK', false)

  return {
    // The wait before a failed delivery's first retry; each later retry doubles it, up to an hour.
    // Only a local stack may wait less (the e2e suite does).
    firstRetryMs: localStack
      ? boundedInt('NUPHOS_WEBHOOK_FIRST_RETRY_MS', FIRST_RETRY_MS, FIRST_RETRY_BOUNDS)
      : FIRST_RETRY_MS,
  }
}
