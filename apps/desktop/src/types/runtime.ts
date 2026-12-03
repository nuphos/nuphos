/** Every agent a team runtime can run. This computer's own agent is narrower: `LocalAgentProvider`. */
export const AGENT_PROVIDERS = [
  'claude-code',
  'codex',
  'grok',
  'antigravity',
  'opencode',
  'hermes',
  'dsh',
  'pi',
  'cursor',
  'codebuddy',
] as const

export type AgentProvider = (typeof AGENT_PROVIDERS)[number]

/** Each agent's name, the account its sign-in uses, and whether it is still a preview. */
export const AGENT_PROVIDER: Record<
  AgentProvider,
  { label: string; account: string; preview?: boolean }
> = {
  'claude-code': { label: 'Claude Code', account: 'Claude' },
  codex: { label: 'Codex', account: 'ChatGPT' },
  grok: { label: 'Grok Build', account: 'xAI' },
  antigravity: { label: 'Antigravity', account: 'Google' },
  opencode: { label: 'OpenCode', account: 'a model provider' },
  hermes: { label: 'Hermes Agent', account: 'a model provider' },
  dsh: { label: 'DeepSeek Harness', account: 'a model provider', preview: true },
  pi: { label: 'Pi', account: 'a model provider', preview: true },
  cursor: { label: 'Cursor', account: 'Cursor', preview: true },
  codebuddy: { label: 'CodeBuddy', account: 'CodeBuddy', preview: true },
}

/**
 * An agent's entry. A newer backend can list an agent this build does not know yet; it is
 * named by its id instead of taking the window down.
 */
export function agentProvider(provider: string): (typeof AGENT_PROVIDER)[AgentProvider] {
  return Object.hasOwn(AGENT_PROVIDER, provider)
    ? AGENT_PROVIDER[provider as AgentProvider]
    : { label: provider, account: 'a model provider' }
}

export type LocalRuntimeSummary = {
  ownerUserId: string
  deviceId: string
  deviceLabel: string
  /** The agent's own name; absent while it has its provider's. */
  agentLabel?: string
  /**
   * What this agent is shown as on its own computer when that computer holds more than one
   * account for its provider: the provider's name and the account it is signed in as. Worked
   * out by the desktop for the owner alone, never part of the catalog payload, so no other
   * member of the team sees whose account an agent runs on.
   */
  accountLabel?: string
  /** Set for an extra agent beyond the device's default one of its provider. */
  instanceId?: string
  /** The team member who added this agent, and when; absent for older and default agents. */
  addedBy?: { userId: string; at: string }
  /** Whether its computer is connected now. Away, the agent stays listed with its last state. */
  online?: boolean
  /** Its computer opens its own screen on request (runtime-desktop). */
  desktopOpen?: true
  /** The owner's own `claude` sign-in, last reported while away; null when the computer cannot tell. */
  signedIn: boolean | null
  /** Someone lost access since it was signed in; only a sign-in through Nuphos renews it. */
  signInEnded?: true
  /** Why the runtime CLI failed its existing startup probe. */
  probeError?: string
  /** Who signed it in through Nuphos, and when, while it is signed in. */
  signedInBy?: { userId: string; at: string }
  /** Seen signed in at least once; a host's default agent no one used, or a failed sign-in, has none. */
  everSignedIn?: true
  /** Provider usage that computer reported; the backend normalizes it. */
  usage?: unknown
  /** When that computer read the usage above. */
  usageAt?: string
  /** Set when this computer is one of the owner's Boxes: who provides the machine, and no more.
   *  The machine's state belongs to the device list (box-instabox-state.ts), which reads it from
   *  the provider; this list is polled far too often to ask. */
  box?: { provider: 'instabox' | 'k8s' }
  /** Set when it is a teammate's own computer they share with the viewer. */
  shared?: { level: 'approve' | 'full' }
}

export type RuntimeInstance = {
  /** Registered but not reachable yet, so nothing can move onto it. */
  notReady?: boolean
  id: string
  provider: AgentProvider
  label: string
  /** The image a managed runtime runs. */
  image?: string
  status: 'active' | 'disabled'
  kind: 'managed' | 'external' | 'development' | 'local'
  /** Self-hosted only: `paired` holds this team's own key; `password` shares the agent's password. */
  connection?: 'paired' | 'password'
  /** Set for `local`: one of the signed-in user's own computers. */
  local?: LocalRuntimeSummary
  deletion?: { state: 'deleting'; error?: string }
  /** This computer's agent, known locally before the team catalog lists it. */
  starting?: boolean
  createdAt: string
}

/** A runtime the operator runs themselves: Nuphos only learns where it is and
 *  the password its container was started with. The backend detects the
 *  provider when it is omitted and names the runtime after its host. */
export type RegisterExternalRuntimeInput = {
  url: string
  password: string
  provider?: RuntimeInstance['provider']
}

/** Best-effort agent detection for a runtime the operator has not registered
 *  yet, from just the address and password the connect form collects.
 *  `provider` is null when the runtime is unreachable or its adapter did not
 *  identify itself. */
export type ExternalRuntimeProviderProbe = { provider: RuntimeInstance['provider'] | null }

/** Exchanges a pairing code from the agent's console for this team's own key.
 *  `replaceRuntimeId` rotates an existing connection to the same agent in place. */
export type PairExternalRuntimeInput = {
  url: string
  code: string
  label?: string
  replaceRuntimeId?: string
}

export type PairedExternalRuntime = {
  id: string
  label?: string
  provider: RuntimeInstance['provider']
  replaced: boolean
}

export type UpdateRuntimeInput = {
  label?: string
  status?: RuntimeInstance['status']
}

export type RuntimeQuotaWindow = {
  id: string
  label: string
  usedPercent: number
  resetsAt: string | null
  /** A window measured in money, as a Box's free credit is: what is left, in US dollars. */
  remainingUsd?: number
  /** What that money window started at. Older backends leave it out. */
  limitUsd?: number
}

export type RuntimeQuota = {
  runtimeId: string
  provider: RuntimeInstance['provider']
  fetchedAt: string
  available: boolean
  reason?: string
  /** The agent could not be reached to ask; the Agents page shows it offline. */
  offline?: true
  plan?: string
  windows: RuntimeQuotaWindow[]
}

export type RuntimeMetricSample = {
  /** ISO time of the 30-second bucket the sample belongs to. */
  at: string
  cpuMillicores: number | null
  memoryBytes: number | null
  /** Conversations attached to the runtime. */
  sessions: number | null
  /** Size and usage of the runtime's home volume (a self-hosted one's reported volumes). */
  diskTotalBytes: number | null
  diskUsedBytes: number | null
}

export type RuntimeMetrics = { samples: RuntimeMetricSample[] }

export type RuntimeQuotaHistoryRange = '1d' | '7d' | '30d'

/** One usage window of one agent over time, the highest use in each bucket. */
export type RuntimeQuotaHistorySeries = {
  runtimeId: string
  windowId: string
  label: string
  points: { at: string; usedPercent: number }[]
}

/** One step of a sign-in that asks before it authorizes (OpenCode, DeepSeek Harness). */
export type RuntimeLoginStep =
  | { kind: 'choose'; message: string; options: { value: string; label: string; hint?: string }[] }
  | { kind: 'input'; message: string; placeholder?: string; secret?: boolean }
  | { kind: 'browser'; url: string; instructions?: string; paste?: 'code' | 'address' }

export type RuntimeLoginStatus = {
  attemptId: string
  /** `signed_out`: the runtime removed the API key it was signed in with, as asked. */
  state: 'starting' | 'awaiting_authorization' | 'connected' | 'signed_out' | 'failed' | 'cancelled'
  verificationUri?: string
  userCode?: string
  authorizationUrl?: string
  step?: RuntimeLoginStep
  codeSubmitted?: boolean
  /** The computer is installing the agent's CLI before the sign-in starts. */
  installing?: true
  error?: string
  expiresAt: string
}
