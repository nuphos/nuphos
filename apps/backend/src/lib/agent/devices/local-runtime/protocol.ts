import { z } from 'zod'

import { boxMetricsSchema } from '../metrics-schema'

import { agentUpdateSchema } from './agent-update-schema'
import { LOCAL_AGENT_PROVIDERS } from './local-agent-providers'
import { localUsageSchema } from './usage-schema'

import type { LocalAgentProvider } from './local-agent-providers'
import type { TunnelPurpose } from './tunnel-purpose'
import type { EncryptedTurn } from '@/lib/team-encryption'

export type { LocalAgentProvider, TunnelPurpose }

export { LOCAL_AGENT_PROVIDERS }

const controlChoicesSchema = z
  .array(
    z.object({
      value: z.string().max(100),
      name: z.string().max(200),
      // Claude names the level its "default" stands for here.
      description: z.string().max(200).optional(),
    }),
  )
  .max(100)
  // DeepSeek Harness offers "Provider default" as an empty value, the same as setting none:
  // nothing to pick, and one such choice must not cost the agent its whole model list.
  .transform((choices) => choices.filter(({ value }) => value))

/** Off and each speed the agent offers (Fast, Ultrafast). Older probes sent on/off as a boolean. */
export const fastChoicesSchema = z.union([
  z.boolean().transform((on) =>
    on
      ? [
          { value: 'on', name: 'On' },
          { value: 'off', name: 'Off' },
        ]
      : [],
  ),
  controlChoicesSchema,
])

const modelControlsSchema = z.object({
  effort: controlChoicesSchema,
  fast: fastChoicesSchema,
  defaultFast: z.string().max(100).optional(),
  defaultEffort: z.string().max(100).optional(),
})

export const runtimeModelsSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(500),
      name: z.string().min(1).max(200),
      description: z.string().max(1000).optional(),
    }),
  )
  .max(500)

/** What the computer's agent advertises before any conversation. */
export const localModelCatalogSchema = z.object({
  models: runtimeModelsSchema,
  // Empty on a controls-only report, which names no model to default to.
  defaultModel: z.string().max(500),
  controls: z.record(z.string().max(500), modelControlsSchema),
  /** The runtime offered settings but no model list; its controls sit under `default`. */
  controlsOnly: z.literal(true).optional(),
  /** The computer read this agent's models and the read failed, so this emptiness is
   *  not a list still on its way and nobody should be told to wait for one. */
  failed: z.literal(true).optional(),
})

/** One agent the computer is running right now; absent from `agents` when it is not. */
const localAgentStatusSchema = z.object({
  cli: z.object({
    installed: z.boolean(),
    loggedIn: z.boolean().nullable(),
    /** Signed in with an API key rather than an account; never the key itself. */
    apiKey: z.boolean().optional().catch(undefined),
    customProvider: z.string().max(300).optional().catch(undefined), // Its host only.
    /** An added agent's CLI being installed by the computer, or why that failed. */
    installing: z.boolean().optional().catch(undefined),
    installError: z.string().max(500).optional().catch(undefined),
    probeError: z.string().max(500).optional().catch(undefined),
  }),
  version: z.string().max(200).optional(),
  // Never fatal, like usage: a catalog over its bounds costs the model picker,
  // not the computer's presence.
  models: localModelCatalogSchema.optional().catch(undefined),
  /** The provider's own usage body, as the computer read it with its own
   *  credential, narrowed to the fields runtime-quota normalizes. Unknown keys
   *  are stripped rather than rejected: a provider may add a window, and this
   *  must not be a way to relay anything else to the rest of the team. */
  // Never fatal: usage is decoration, and a reading that does not fit must not
  // cost the computer its whole heartbeat.
  usage: localUsageSchema.optional().catch(undefined),
  /** When that computer read it. Codex reports its windows as offsets from the
   *  moment it was asked, so normalizing against anything else drifts. */
  usageAt: z.string().max(40).optional().catch(undefined),
  /** The account whose quota it spends, as a hash only that computer can make. */
  accountKey: z.optional(z.string().regex(/^[0-9a-f]{20}$/u)).catch(undefined),
})

export type LocalAgentStatus = z.infer<typeof localAgentStatusSchema>

export const agentInstanceSchema = z.object({
  instanceId: z.string().uuid(),
  provider: z.enum(LOCAL_AGENT_PROVIDERS),
  label: z.string().trim().min(1).max(200),
  /** Pending until its first sign-in; only ready agents are listed. Absent from older hosts. */
  state: z.enum(['pending', 'ready']).optional(),
  vault: z.literal(true).optional(),
})
export type AgentInstance = z.infer<typeof agentInstanceSchema>
export const localAgentInstanceStatusSchema = localAgentStatusSchema.merge(agentInstanceSchema)
export type LocalAgentInstanceStatus = z.infer<typeof localAgentInstanceStatusSchema>

export const localRuntimeStatusSchema = z.object({
  agentInstances: z.boolean().optional(),
  /** Its own agents it lists, each removable for good; only these are reported. Without it, every CLI's default (#6501). */
  agentInventory: z.array(z.string()).optional(),
  agentReset: z.boolean().optional(),
  /** The agents it takes a custom provider for from another device (`method: 'setCustomProvider'`). */
  customProviders: z.array(z.string().max(50)).max(20).optional().catch(undefined),
  instances: z
    .array(localAgentInstanceStatusSchema)
    .max(100)
    .refine(
      (instances) =>
        new Set(instances.map((instance) => instance.instanceId)).size === instances.length,
      'Duplicate agent instance id',
    )
    .optional(),
  localAttachments: z.boolean().optional(),
  fileImport: z.boolean().optional(),
  secureFileRead: z.boolean().optional(),
  secureFileWrite: z.boolean().optional(),
  localExec: z.boolean().optional(),
  localUpload: z.boolean().optional(),
  localDownload: z.boolean().optional(),
  localMetrics: z.boolean().optional(),
  localTerminal: z.boolean().optional(),
  localCua: z.boolean().optional(),
  /** This computer's Desktop drives its workspace browser tabs for `local_browser`. */
  localBrowser: z.boolean().optional(),
  /** This computer's Desktop streams a dock browser tab to its owner's phone. */
  localBrowserView: z.boolean().optional(),
  /** It opens and seals the tool calls of an end-to-end encrypted team's conversations. */
  sealedTools: z.boolean().optional(),
  /** This computer opens a conversation's desktop on request (`method: 'desktop'`), or its own screen (#5321), and serves it over WebRTC (`webrtc`, #7476). */
  desktopOpen: z.boolean().optional(),
  ownScreen: z.boolean().optional(),
  webrtc: z.boolean().optional(),
  /** The `nuphos` CLI running this host; a Box updates by installing a newer one. */
  cliVersion: z.string().max(50).optional(),
  /** The Nuphos Desktop running this host, and an update it found: downloading, or staged for
   *  the restart its owner may ask for from another computer (`method: 'update'`). Never fatal. */
  app: z
    .object({
      version: z.string().max(50),
      update: z.object({ version: z.string().max(50), ready: z.boolean() }).optional(),
    })
    .optional()
    .catch(undefined),
  agentUpdate: agentUpdateSchema,
  /** Whether this computer installs updates by itself when idle; `method: 'autoInstall'` sets it. */
  autoInstall: z.boolean().optional().catch(undefined),
  /** Whether this computer reclaims memory under pressure; `method: 'memoryProtection'` sets it. */
  memoryProtection: z
    .object({ enabled: z.boolean(), stopDocker: z.boolean() })
    .optional()
    .catch(undefined),
  /** Its owner lets it take a Custom ACP from their other devices (`method: 'setCustomAgent'`). */
  customAgentRemote: z.boolean().optional().catch(undefined),
  /** Desktops this computer runs for conversations (a Box: its one X display; a Mac: its screen, :0), once per session using it. */
  desktops: z
    .array(
      z.object({
        display: z.number().int().min(0),
        sessionId: z.string().min(1).max(128),
      }),
    )
    .max(64)
    .optional(),
  // One optional status per agent a computer can run.
  agents: z.object(
    Object.fromEntries(
      LOCAL_AGENT_PROVIDERS.map((provider) => [provider, localAgentStatusSchema.optional()]),
    ) as Record<LocalAgentProvider, z.ZodOptional<typeof localAgentStatusSchema>>,
  ),
  backendUrl: z.string().url().max(500).optional(),
  /** Why one of the computer's own agents is missing from `agents`. Never fatal. */
  agentErrors: z
    .object(
      Object.fromEntries(
        LOCAL_AGENT_PROVIDERS.map((provider) => [provider, z.string().max(500).optional()]),
      ) as Record<LocalAgentProvider, z.ZodOptional<z.ZodString>>,
    )
    .optional()
    .catch(undefined),
})

export type LocalRuntimeStatus = z.infer<typeof localRuntimeStatusSchema>

const streamIdSchema = z.string().min(1).max(64)
// One ACP frame; openab caps a session/update well below this.
const maxPayload = 8 * 1024 * 1024
const bytes = z.instanceof(Buffer).refine((data) => data.length <= maxPayload)
const payload = z.string().max(maxPayload).or(bytes)

/** Desktop → backend over the tunnel WebSocket. */
export const desktopFrameSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('status'), status: localRuntimeStatusSchema }),
  z.object({ t: z.literal('metrics'), metrics: boxMetricsSchema }),
  z.object({ t: z.literal('opened'), s: streamIdSchema }),
  z.object({ t: z.literal('data'), s: streamIdSchema, d: payload }),
  z.object({
    t: z.literal('close'),
    s: streamIdSchema,
    code: z.number().int().optional(),
    reason: z.string().max(500).optional(),
  }),
  z.object({ t: z.literal('pong') }),
  // Why the computer gave up its previous tunnel, sent once the new one is open.
  z.object({
    t: z.literal('dropped'),
    reason: z.enum(['idle', 'error', 'closed', 'reconnect']),
    code: z.number().int().optional(),
    silentMs: z.number().int().nonnegative(),
  }),
])

export type DesktopFrame = z.infer<typeof desktopFrameSchema>

/** Backend → desktop over the tunnel WebSocket. */
export type BackendFrame =
  | {
      t: 'open'
      s: string
      purpose: TunnelPurpose
      provider?: LocalAgentProvider
      instanceId?: string
      /** The computer may send this stream's bytes in binary frames (`parseFrame`); an older one ignores it. */
      binary?: true
      /** The encrypted conversation this tool call is sealed for. */
      e2e?: EncryptedTurn
    }
  | { t: 'data'; s: string; d: string }
  | { t: 'close'; s: string; reason?: string }
  /** `every`: the heartbeat in ms, from which the computer derives its own idle timeout. */
  | { t: 'ping'; every: number }
  | { t: 'metrics'; leaseMs: number }

/** The close reason on a stream whose person just lost the computer. */
export const ACCESS_REMOVED_REASON = 'Your access to this computer was removed'

/** Any replica → the replica holding the device's tunnel. */
export type HolderMessage =
  | {
      t: 'open'
      s: string
      conn: string
      teamId: string
      /** Who opened the stream; the tunnel's owner only routes it. */
      actorId: string
      purpose: TunnelPurpose
      provider?: LocalAgentProvider
      instanceId?: string
      e2e?: EncryptedTurn
    }
  /** `conn` names the tunnel the stream opened on; a replica from before it was added sends none. */
  | { t: 'data'; s: string; d: string; conn?: string }
  | { t: 'close'; s: string }
  | { t: 'supersede'; conn: string; previous?: string }
  | { t: 'revoke' }
  /** A session or token of the owner ended: check this tunnel's sign-in again. */
  | { t: 'recheck' }
  /** Close what one person opened, of every team or only `teamId`'s; the tunnel and everyone else's streams stay. */
  | { t: 'revoke-actor'; actorId: string; teamId?: string }
  /** The holder's own echo, proving its subscription still delivers. */
  | { t: 'ping'; conn: string }
  | { t: 'metrics'; conn: string; leaseMs: number }

export function holderChannel(userId: string, deviceId: string): string {
  return `agent:device:runtime:holder:${userId}:${deviceId}`
}

export function streamChannel(streamId: string): string {
  return `agent:device:runtime:stream:${streamId}`
}

export function parseJson<T>(raw: string): T | undefined {
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

/** An added agent by its instance id, or a Box's default agent by its provider. */
export type RemovableAgent = { instanceId: string } | { provider: LocalAgentProvider }
