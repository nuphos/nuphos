import { bool, boundedInt, optional, optionalList } from './env'

// The configurable output-token envelope; deployments should keep
// ATLAS_AGENT_MAX_OUTPUT_TOKENS at or below what the runtime's model supports.
const AGENT_OUTPUT_TOKEN_CONFIG_MAX = 128_000

const TURN_OFFLINE_GRACE_MS = 60_000
const SESSION_REATTACH_DELAYS_MS = [0, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000]

/** `NUPHOS_SESSION_REATTACH_DELAYS_MS`, or the default when unset or not all whole milliseconds. */
function reattachDelays(): number[] {
  const delays = optionalList('NUPHOS_SESSION_REATTACH_DELAYS_MS').map(Number)

  return delays.length > 0 && delays.every((ms) => Number.isInteger(ms) && ms >= 0 && ms <= 600_000)
    ? delays
    : SESSION_REATTACH_DELAYS_MS
}

const TUNNEL_TIMER_BOUNDS = { min: 500, max: 60_000 }

export function agentConfig() {
  // Set by deploy/compose, `bun run dev` and the e2e stack. Never applies to production backends.
  const localStack = process.env.NODE_ENV !== 'production' && bool('NUPHOS_LOCAL_STACK', false)

  return {
    // Track B SPI: memory backend id — must name a registered provider (boot
    // assertion in memory-slots/index.ts fails the deploy on a typo, never a
    // turn). External-residency ids are rejected as the global default (A1:
    // override-only, consent-gated).
    memoryProvider: optional('MEMORY_PROVIDER') ?? 'native',
    // 0 preserves all history. Positive values expire both headers and chunks.
    mongoTraceRetentionDays: boundedInt('AGENT_MONGO_TRACE_RETENTION_DAYS', 0, {
      min: 0,
      max: 36500,
    }),
    maxOutputTokens: boundedInt('ATLAS_AGENT_MAX_OUTPUT_TOKENS', 32_000, {
      min: 1,
      max: AGENT_OUTPUT_TOKEN_CONFIG_MAX,
    }),
    modelOutputBudgetTokens: boundedInt('ATLAS_AGENT_MODEL_OUTPUT_BUDGET_TOKENS', 30_000, {
      min: 1,
      max: AGENT_OUTPUT_TOKEN_CONFIG_MAX,
    }),
    backendUrl: optional('NUPHOS_BACKEND_URL') ?? optional('ATLAS_BACKEND_URL'),
    // Reachable from outside the cluster. Self-hosted runtimes fetch skills
    // and call Nuphos tools here; managed pods keep using the Service.
    publicBackendUrl: optional('NUPHOS_PUBLIC_BACKEND_URL'),
    triggers: {
      maxPerTeam: 500,
    },
    // Conversations idle this many days are archived by an hourly sweep; 0 = off.
    autoArchiveIdleDays: boundedInt('AGENT_AUTO_ARCHIVE_IDLE_DAYS', 7, { min: 0, max: 365 }),
    // How long a turn waits for its agent host to come back, and the back-off that reattaches
    // the host's sessions. Only a local stack may shorten them, so the e2e suite need not wait
    // minutes. Keep grace < the reattach delays' sum < twice the grace, as the defaults are.
    turnOfflineGraceMs: localStack
      ? boundedInt('NUPHOS_TURN_OFFLINE_GRACE_MS', TURN_OFFLINE_GRACE_MS, {
          min: 1_000,
          max: 600_000,
        })
      : TURN_OFFLINE_GRACE_MS,
    sessionReattachDelaysMs: localStack ? reattachDelays() : SESSION_REATTACH_DELAYS_MS,
    // How often the backend pings a computer's runtime tunnel, and the silence that ends it
    // (5 s and 15 s by default). Only a local stack may shorten them. Each ping tells the
    // Desktop how often it comes, and the Desktop gives up after 2.4 of them (12 s by default),
    // so keep the silence here longer than that. Unset, the tunnel keeps its own defaults.
    tunnelHeartbeatMs:
      localStack && optional('NUPHOS_TUNNEL_HEARTBEAT_MS')
        ? boundedInt('NUPHOS_TUNNEL_HEARTBEAT_MS', 0, TUNNEL_TIMER_BOUNDS)
        : undefined,
    tunnelIdleTimeoutMs:
      localStack && optional('NUPHOS_TUNNEL_IDLE_TIMEOUT_MS')
        ? boundedInt('NUPHOS_TUNNEL_IDLE_TIMEOUT_MS', 0, TUNNEL_TIMER_BOUNDS)
        : undefined,
    ragApiKey: optional('RAG_API_KEY'),
    tavilyApiKey: optional('TAVILY_API_KEY'),
    firecrawlApiKey: optional('FIRECRAWL_API_KEY'),
  }
}
