import type { BoxStatus } from './box-types.ts'
import type { CustomProviderAgent, CustomProviderSaved } from './custom-provider-types.ts'
import type { CustomAgentInput, LocalAgentProvider } from './local-agent-providers.ts'
export type { CustomAgentInput, LocalAgentProvider }
export type * from './custom-provider-types.ts'

export type DeviceIdentity = {
  deviceId: string
  label: string
  createdAt: string
}

export type DeviceExecOutcome =
  'ok' | 'timeout' | 'device_offline' | 'rejected' | 'error' | 'unknown'

export type DeviceExecOrigin = 'user' | 'trigger' | 'automation' | 'database-alert'

export type DeviceExecAuditEntry = {
  id: string
  deviceId: string
  actorUserId: string
  conversationOwnerUserId: string
  origin: DeviceExecOrigin
  teamId: string
  sessionId: string
  conversationTitle: string | null
  command: string
  commandRedacted: boolean
  requestedAt: string
  dispatchedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  outcome: DeviceExecOutcome
  exitCode: number | null
  reason: string | null
}

export type DeviceExecAuditPage = {
  entries: DeviceExecAuditEntry[]
  nextCursor: string | null
}

/** The agents this app signs in itself, through their own CLI login; the rest sign in from Nuphos. */
export type CliLoginProvider = 'claude-code' | 'codex'

/** A Vault item shared with a computer, by its owner's id and its name. */
export type VaultRef = { owner: string; item: string }

/** Claude Code tokens shared with a computer via Vault (never values); `current` is the agent's. */
export type VaultTokens = {
  vaults: string[]
  tokens: (VaultRef & { ownerName: string })[]
  current?: VaultRef | null
}

export type DeviceAgentInstance = {
  instanceId: string
  provider: LocalAgentProvider
  label: string
  runtimeId: string
  /** Exists only once signed in; until then the Box holds it pending. */
  state?: 'pending'
}

export type AgentCliStatus =
  | { installed: false; version?: string; bundled?: true; error?: string }
  | {
      installed: true
      path: string
      version?: string
      loggedIn: boolean | null
      account?: string
      /** Signed in with an API key, or the host of a custom provider, rather than an account. */
      apiKey?: true
      customProvider?: string
      /** Lives inside an app bundle, which updates it. */
      bundled?: true
    }

export type LocalAgentState = {
  available: boolean
  /** This computer lists it; one it does not is only read, so its own sign-in can be offered. */
  adopted: boolean
  /** Not listed, and its host can list it with the sign-in the computer's own CLI has. */
  adoptable?: true
  online: boolean
  error?: string
  cli: AgentCliStatus | null
}

/** One added agent of a provider on this computer, as its host reports it. */
export type LocalAgentInstance = {
  instanceId: string
  provider: LocalAgentProvider
  label: string
  workspace: string | null
} & LocalAgentState

export type LocalAgentLoginState = {
  state: 'idle' | 'waiting' | 'checking' | 'connected' | 'failed' | 'cancelled'
  url?: string
  userCode?: string
  error?: string
}

export type SleepPreferences = { mode: 'off' | 'tasks' | 'host'; onlyOnAC: boolean }
export type SleepState = SleepPreferences & {
  supported: boolean
  active: boolean
  reason: 'unsupported' | 'off' | 'battery' | 'signed-out' | 'idle' | 'active'
}

export type LocalRuntimeState = {
  detectionDisabled?: boolean
  sleepPrevention?: SleepState
  claudeLogin?: LocalAgentLoginState
  codexLogin?: LocalAgentLoginState
  agents: Record<LocalAgentProvider, LocalAgentState>
  /** The added agents of this computer, in the order its host keeps them. */
  instances?: LocalAgentInstance[]
  workspace: string | null
  userId: string | null
  /** This computer's own connection to Nuphos, while someone is signed in. */
  connection?: 'online' | 'reconnecting' | 'superseded' | 'revoked'
  customProviders?: Partial<Record<CustomProviderAgent, CustomProviderSaved>>
  customAgent?: CustomAgentInput
  /** Whether the owner may set it from another device. */
  customAgentRemote?: boolean
  /** Each added OpenCode's own provider, by instance id. */
  instanceProviders?: Record<string, CustomProviderSaved>
  deviceId?: string
  machineDeviceIds?: string[]
}

/** `connecting`: the machine runs but its host has not joined yet. */
export type BoxState = 'creating' | 'connecting' | 'running' | 'paused' | 'error'

/** How far an owner lets teammates use their own computer's Local Agent. */
export type LocalShareLevel = 'off' | 'approve' | 'full'

/** Who a computer is shared with in one team, and how far. `managerIds` is from before #7535,
 *  when some users also managed it; the backend now adds any sent to the users. */
export type LocalShareInput = {
  level: LocalShareLevel
  everyone: boolean
  userIds: string[]
  managerIds?: string[]
}

/** A computer's share in one team. */
export type LocalAgentShareState = {
  share: LocalShareInput
  /** From before #7535: the same people as the users now, or absent from older backends. */
  managerIds?: string[]
}

/** A teammate the owner trusts on their computer; `expiresAt` null until taken back. */
export type LocalShareTrust = { actorId: string; expiresAt: string | null }

/** Who was asked to sign an agent in, or reminded to approve; a repeat notifies nobody. */
export type SignInAsk = { askedName: string; notified: boolean }

export type { BoxAccess, BoxStatus } from './box-types.ts'

export type DeviceMetrics = {
  sampledAt: string
  cpuPercent: number
  memory: { used: number; total: number }
  disk: { used: number; total: number }
  /** When this host last saw the kernel's OOM kill count rise (Linux): it stopped a process for memory. */
  oomKilledAt?: string
}

export type DeviceMetricsStatus = 'offline' | 'unsupported' | 'waiting' | 'stale' | 'live'

/** `teamId` is the page's team: Boxes are listed only inside one. */
export type AgentDeviceListOptions = { metrics?: boolean; teamId?: string }

export type AgentDevice = {
  metricsStatus?: DeviceMetricsStatus
  metricsReceivedAt?: string | null
  metrics?: DeviceMetrics | null
  deviceId: string
  label: string
  platform: string
  model?: string
  createdAt?: string
  allowLocalExec?: boolean
  online?: boolean
  /** The viewer's access: 'owner' also renames it and chooses who it is shared with. Since #7535
   *  everyone else it is shared with may do the same: the backend still sends 'manage' to former
   *  managers and 'use' to the rest only so released apps behave as before. */
  access?: 'use' | 'manage' | 'owner'
  /** Whether the viewer may remove it, or delete it when it is a Box. Missing from older backends. */
  canDelete?: boolean
  /** Who owns it: whoever added a person's computer or created a cloud computer. */
  ownerUserId?: string
  /** For the owner: when and from where the host last reported in. */
  lastSeenAt?: string
  lastSeen?: { ip: string; city?: string; country?: string } | null
  box?: BoxStatus
  /** A Box's displays of the viewer's own conversations, besides its own :1. */
  desktops?: { display: number; sessionId: string; title: string }[]
  desktopRuntimeId?: string // The viewer's own computer: the runtime id that opens its screen.
  app?: { version: string; update?: { version: string; ready: boolean } } // The viewer's other computer's Nuphos Desktop.
  customAgentRemote?: boolean // The viewer's own computer: it lets them add a Custom ACP from here.
  customProviders?: string[] // The agents on it whose custom provider can be set from here.
  outdated?: 'desktop' | 'cli' // Which Nuphos on it is older than the backend supports.
  /** Whether it updates itself when idle or reclaims memory under pressure; absent on older hosts. */
  autoInstall?: boolean
  memoryProtection?: { enabled: boolean; stopDocker: boolean }
}

export type AgentDeviceList = {
  devices: AgentDevice[]
  /** False or missing when this backend cannot create Boxes. */
  boxAvailable?: boolean
  /** Whether the viewer may create a Box in the team asked about: only its administrators. */
  canCreateBox?: boolean
}

/** A computer in the team as its administrators see it, whoever's it is and whether they still are a member. */
export type TeamComputer = {
  deviceId: string
  ownerUserId: string
  ownerIsMember: boolean
  label: string
  platform: string
  createdAt: string
  lastSeenAt?: string
  /** Rented from Nuphos: deleted for good, where a member's own computer only leaves the team. */
  box?: true
}

export type BoxSize = { vcpus: number; memMiB: number }

export type { InstaboxAccount } from '../types/provider-accounts.ts'

/** The team's Box vCPU limit and use, from the backend. */
export type BoxUsage = {
  /** Null when unlimited. */
  limitVcpus: number | null
  /** Whether the limit comes from the team's own subscription. */
  subscribed: boolean
  usedVcpus: number | null
  /** A new Box's default size: the smallest of `sizes`. */
  boxVcpus: number | null
  /** The sizes a new Box can have, smallest first; absent from older backends. */
  sizes?: BoxSize[]
  /** Every Box of the team with its own size; `running` ones count against the limit. */
  boxes?: { sandboxId: string; vcpus: number; running: boolean }[]
  /** The billing service; null when this deployment has none. */
  billingUrl: string | null
}

/** The team's running Box vCPUs and its limit over a range, as a step series. */
export type BoxUsageHistory = {
  from: string
  to: string
  points: { at: string; usedVcpus: number; limitVcpus: number | null }[]
}

/** The billing service's read-only summary for the Billing section. */
/** A plan the billing service sells, in the app's language, smallest first. */
export type BoxPlan = {
  name: string
  vcpus: number
  usdPerMonth: number
  recommended: boolean
  example: string
  perks: string[]
}

export type BillingSummary = {
  plan: {
    vcpus: number
    status: string
    currentPeriodEnd: string | null
    cancelAt: string | null
    card: { brand: string; last4: string } | null
  } | null
  invoices: {
    number: string | null
    total: number
    currency: string
    status: string | null
    created: string | null
    url: string | null
  }[]
}

/** A Host alias from the user's own ~/.ssh/config, offered when connecting a computer over SSH. */
export type SshHost = { alias: string; hostName?: string; user?: string }

/** Why Desktop could not set up a computer over SSH. */
export type SshJoinProblem = 'no-ssh' | 'host-key' | 'auth' | 'unreachable' | 'failed'

/** On success, the joined computer's id when the machine reported it. */
export type SshJoinResult =
  { ok: true; deviceId: string | null } | { ok: false; problem: SshJoinProblem }
