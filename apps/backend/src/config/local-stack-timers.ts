// No imports: scripts/e2e loads this under plain `node --experimental-strip-types`, which cannot
// resolve the extensionless imports the rest of config/ uses.

/**
 * The timers a local stack (the e2e suite, `bun run dev`) shortens so tests need not wait minutes.
 * One fixed preset instead of a variable per timer: a new test-only timer goes here.
 *
 * Keep the orders the defaults hold: turn grace (60 s) < reattach delays' sum (108 s) < twice the
 * grace, and the tunnel's ping interval < the Desktop's give-up (2.4 pings) < the backend's idle
 * timeout (the Desktop derives its own from each ping). The longest planned outage outside
 * channel-away is about 8 s (question-scenarios).
 */
export const LOCAL_STACK_TIMERS: {
  turnOfflineGraceMs: number
  sessionReattachDelaysMs: number[]
  tunnelHeartbeatMs: number
  tunnelIdleTimeoutMs: number
  dashboardScheduleSweepMs: number
  webhookFirstRetryMs: number
} = {
  /** A turn waits this long for an agent host that went away. */
  turnOfflineGraceMs: 20_000,
  /** The back-off that reattaches that host's sessions; it sums to 33 s, and 20 < 33 < 40. */
  sessionReattachDelaysMs: [0, 1_000, 2_000, 5_000, 10_000, 15_000],
  /** How often the backend pings a computer's runtime tunnel (the Desktop gives up after 2.4). */
  tunnelHeartbeatMs: 2_000,
  /** The silence that ends the tunnel on the backend side. */
  tunnelIdleTimeoutMs: 6_000,
  /** How often the dashboard refresh scheduler looks for due slots; the slots stay the same. */
  dashboardScheduleSweepMs: 2_000,
  /** The wait before a failed webhook delivery's first retry. */
  webhookFirstRetryMs: 1_000,
}

/**
 * The preset when this backend is a local stack (`NUPHOS_LOCAL_STACK`, set by deploy/compose,
 * `bun run dev` and the e2e stack), else `undefined`. Never applies to production backends.
 */
export function localStackTimers(): typeof LOCAL_STACK_TIMERS | undefined {
  return process.env.NODE_ENV !== 'production' &&
    /^(1|true|yes|on)$/i.test(process.env.NUPHOS_LOCAL_STACK ?? '')
    ? LOCAL_STACK_TIMERS
    : undefined
}
