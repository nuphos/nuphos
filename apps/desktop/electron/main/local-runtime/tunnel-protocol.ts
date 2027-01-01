import type { LocalAgentProvider } from './agent-cli.ts'
import type { AgentUpdateStatus } from './agent-update-request.ts'
import type { AppUpdateStatus } from './app-update-request.ts'
import type { LocalModelCatalog } from './model-probe.ts'
import type { SealedFor } from '../../vault/computer-call.ts'

export type TunnelPurpose = 'transport' | 'control'
/** What a backend stream may ask this computer for: an agent, one of its local tools, or its agent inventory. */
export type StreamPurpose =
  | TunnelPurpose
  | 'exec'
  | 'upload'
  | 'download'
  | 'file'
  | 'attachments'
  | 'terminal'
  | 'cua'
  | 'browser'
  | 'browserView'
  | 'vnc'
  | 'instances'

export type OpenFrame = {
  t: 'open'
  s: string
  purpose: StreamPurpose
  provider?: LocalAgentProvider
  instanceId?: string
  /** The team it is opened for; an older backend never says. */
  teamId?: string
  /** The backend takes this stream's bytes in binary frames; an older one never says so. */
  binary?: boolean
  /** The encrypted conversation this tool call is sealed for. */
  e2e?: SealedFor
}

export type BackendFrame =
  | OpenFrame
  | { t: 'data'; s: string; d: string }
  | { t: 'close'; s: string; reason?: string }
  /** `every`: how often the backend pings, which older backends leave out. */
  | { t: 'ping'; every?: number }

/** Why this computer gave up its last tunnel; the backend never sees that close itself. */
export type TunnelDrop = {
  reason: 'idle' | 'closed'
  code: number | undefined
  /** Time since the last frame from the backend. */
  silentMs: number
}

export function parseFrame(raw: unknown): BackendFrame | null {
  if (typeof raw !== 'string') return null
  try {
    const frame = JSON.parse(raw) as BackendFrame

    return typeof frame === 'object' && typeof frame.t === 'string' ? frame : null
  } catch {
    return null
  }
}

/** A stream's bytes as one binary frame: a byte with the stream id's length, the id, then the bytes. */
export function binaryFrame(s: string, bytes: Buffer): Buffer {
  return Buffer.concat([Buffer.from([s.length]), Buffer.from(s, 'latin1'), bytes])
}

/** Lists only the agents running right now; the owner sees exactly these. */
export type LocalRuntimeTunnelStatus = {
  agents: Partial<
    Record<
      LocalAgentProvider,
      {
        cli: {
          installed: boolean
          loggedIn: boolean | null
          apiKey?: true
          /** The custom provider it runs on, by host (or name, one from the host's environment). */
          customProvider?: string
          /** An added agent's CLI being installed, or why that failed. */
          installing?: true
          installError?: string
          probeError?: string
        }
        usage?: unknown
        usageAt?: string
        /** Which account's quota it spends, hashed on that computer. */
        accountKey?: string
        version?: string
        models?: LocalModelCatalog
      }
    >
  >
  /** Why one of the computer's own agents is missing from `agents`. */
  agentErrors?: Partial<Record<LocalAgentProvider, string>>
  instances?: ({
    instanceId: string
    provider: LocalAgentProvider
    label: string
    /** Pending until its first sign-in; the backend lists only ready agents. */
    state?: 'pending' | 'ready'
    /** Signed in with a token shared through the Vault: listed only while it is reported. */
    vault?: true
  } & Partial<NonNullable<LocalRuntimeTunnelStatus['agents']['codex']>>)[]
  backendUrl?: string
  /** The computer's own agents it lists, running or not, each removable for good (#6501). */
  agentInventory?: LocalAgentProvider[]
  cliVersion?: string
  /** This Nuphos Desktop and the update it found; its owner restarts into it with `method: 'update'`. */
  app?: AppUpdateStatus
  /** Whether this computer installs updates by itself when idle; the card sets it with `method: 'autoInstall'`. */
  autoInstall?: boolean
  /** Present where one agent CLI updates with `method: 'agentUpdate'`: the one updating, or why updates failed. */
  agentUpdate?: AgentUpdateStatus
  /** Whether this computer reclaims memory under pressure; `method: 'memoryProtection'` sets it. */
  memoryProtection?: { enabled: boolean; stopDocker: boolean }
  desktops?: { sessionId: string; display: number }[]
  /** Opens a conversation's desktop on request (`method: 'desktop'`). */
  desktopOpen?: boolean
  /** It can serve a desktop as H.264 over WebRTC, besides the RFB bytes (#7476). */
  webrtc?: boolean
  /** What it opens is this computer's own screen, not a desktop per conversation (#5321). */
  ownScreen?: boolean
}
