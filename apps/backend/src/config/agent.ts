import { z } from 'zod'

import { BOT_AVATAR_BACKGROUNDS, BOT_AVATARS } from '../lib/agent/bot-avatars'

import { boundedInt, optional } from './env'
import { localStackTimers } from './local-stack-timers'

// The configurable output-token envelope; deployments should keep
// ATLAS_AGENT_MAX_OUTPUT_TOKENS at or below what the runtime's model supports.
const AGENT_OUTPUT_TOKEN_CONFIG_MAX = 128_000

const TURN_OFFLINE_GRACE_MS = 60_000
const SESSION_REATTACH_DELAYS_MS = [0, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000]

export function agentConfig() {
  const fast = localStackTimers()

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
    // Explicit opt-in kill switch for the Robinhood Trading MCP preset (off by default everywhere,
    // including Compose/Railway/local dev; gates OAuth start, listing, session attach, and proxy).
    // Do not enable until #7356 ships; without it orders are guarded only by the skill prompt and
    // Robinhood's Trade approvals.
    robinhoodMcpEnabled: optional('NUPHOS_ROBINHOOD_MCP_ENABLED') === 'true',
    triggers: {
      maxPerTeam: 500,
    },
    // Conversations idle this many days are archived by an hourly sweep; 0 = off.
    autoArchiveIdleDays: boundedInt('AGENT_AUTO_ARCHIVE_IDLE_DAYS', 7, { min: 0, max: 365 }),
    // Where a built-in Bot face or background may be picked; unset, everywhere.
    botAvatarAvailability: botAvatarAvailability(optional('NUPHOS_BOT_AVATAR_AVAILABILITY')),
    // How long a turn waits for its agent host to come back, and the back-off that reattaches
    // the host's sessions. A local stack shortens them (see local-stack-timers.ts).
    turnOfflineGraceMs: fast?.turnOfflineGraceMs ?? TURN_OFFLINE_GRACE_MS,
    sessionReattachDelaysMs: fast?.sessionReattachDelaysMs ?? SESSION_REATTACH_DELAYS_MS,
    // How often the backend pings a computer's runtime tunnel, and the silence that ends it.
    // Unset (everywhere but a local stack), the tunnel keeps its own defaults.
    tunnelHeartbeatMs: fast?.tunnelHeartbeatMs,
    tunnelIdleTimeoutMs: fast?.tunnelIdleTimeoutMs,
    ragApiKey: optional('RAG_API_KEY'),
    tavilyApiKey: optional('TAVILY_API_KEY'),
    firecrawlApiKey: optional('FIRECRAWL_API_KEY'),
  }
}

const availabilityRules = z.record(
  z.enum([...BOT_AVATARS, ...BOT_AVATAR_BACKGROUNDS]),
  z
    .object({
      teams: z.array(z.string().min(1)).min(1).optional(),
      from: z.string().datetime({ offset: true }).optional(),
      until: z.string().datetime({ offset: true }).optional(),
    })
    .strict()
    .refine(({ from, until }) => !from || !until || Date.parse(from) < Date.parse(until), {
      message: '`from` must be before `until`',
    }),
)

export type BotAvatarAvailability = z.infer<typeof availabilityRules>

/** A face or background left out can be picked by every team at any time. */
export function botAvatarAvailability(raw: string | undefined): BotAvatarAvailability {
  if (!raw) return {}
  let value: unknown

  try {
    value = JSON.parse(raw)
  } catch {
    // Reported below with the variable's name.
  }
  const rules = availabilityRules.safeParse(value)

  if (!rules.success)
    throw new TypeError(`NUPHOS_BOT_AVATAR_AVAILABILITY is invalid: ${rules.error.message}`)

  return rules.data
}
