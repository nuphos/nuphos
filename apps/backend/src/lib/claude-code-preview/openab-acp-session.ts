// Wire-level types for the OpenAB ACP client and the session-creation
// options it forwards to the runtime's inner claude-agent-acp session.
import { runsBehindAcpShim } from './runtime-provider'

import type { PreviewAgentUpdate, PreviewTextMetadata } from './preview-agent-update'
import type { OpenAbProvider } from './runtime-provider'

export const ACP_INITIALIZE_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: { _meta: { 'dev.openab/sessionSnapshots': true } },
  clientInfo: { name: 'nuphos', version: 'poc' },
}

export type PendingCall = {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  /** Re-arms this call's timer; `progress` also restarts its progress window. */
  arm: (progress?: boolean) => ReturnType<typeof setTimeout>
  sessionId?: string
  onTextDelta?: (text: string, metadata?: PreviewTextMetadata) => void
  onAgentUpdate?: (update: PreviewAgentUpdate) => void
  onPermissionRequest?: OpenAbPermissionHandler
  onAccepted?: () => void
  accepted?: boolean
}

type SocketEvent = {
  data?: unknown
  code?: number
  message?: string
  reason?: string
}

export type AcpSocket = {
  readonly readyState: number
  readonly protocol?: string
  addEventListener(type: string, listener: (event: SocketEvent) => void): void
  removeEventListener(type: string, listener: (event: SocketEvent) => void): void
  send(data: string): void
  close(): void
}

export type SocketFactory = (url: string, protocols: string[]) => AcpSocket

// ACP-shape HTTP MCP server declaration, forwarded verbatim to the runtime's
// inner claude-agent-acp session (headers as {name, value} pairs, not a map).
export type AcpHttpMcpServer = {
  name: string
  type: 'http'
  url: string
  headers: { name: string; value: string }[]
}

export type OpenAbAcpClientOptions = {
  url: string
  /** Dialled instead of `url`: the tunnel of a hosted runtime that joined as a device. */
  tunnelUrl?: string
  authKey: string
  socketFactory?: SocketFactory
  connectTimeoutMs?: number
  callTimeoutMs?: number
  /** A prompt's windows of inactivity, of no turn progress and of no first model output. */
  promptTimeoutMs?: number
  promptProgressTimeoutMs?: number
  promptFirstOutputTimeoutMs?: number
  retireGraceMs?: number
}

/** Model settings the runtime applies when it creates the session. */
export type RuntimeDefaults = { model?: string; fast?: string; effort?: string }

export type OpenAbSessionRuntime = {
  defaults?: RuntimeDefaults
  provider?: OpenAbProvider
  env?: Record<string, string>
  workingDirectory?: string
}

export type OpenAbPermissionOption = {
  optionId: string
  name: string
  kind: string
}

export type OpenAbPermissionRequest = {
  sessionId: string
  /** `name` is the tool's real name, from a runtime that sends one. */
  toolCall: { toolCallId: string; title: string; name?: string; rawInput?: unknown }
  options: OpenAbPermissionOption[]
}

export type OpenAbPermissionOutcome = {
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }
}

export type OpenAbPermissionHandler = (
  request: OpenAbPermissionRequest,
) => Promise<OpenAbPermissionOutcome>

type Capabilities = { agentCapabilities?: { _meta?: Record<string, unknown> } } | null

function runtimeCapability(initializeResult: unknown, name: string) {
  return (initializeResult as Capabilities)?.agentCapabilities?._meta?.[name]
}

export const supportsPermissionRelay = (initializeResult: unknown) =>
  runtimeCapability(initializeResult, 'dev.openab/permissionRelay') === true

export const supportsRuntimeAuthority = (initializeResult: Record<string, unknown>) =>
  runtimeCapability(initializeResult, 'dev.openab/sessionAuthority') === 2

/** The runtime accepts `_openab/session/credentials` while a turn runs. */
export const supportsCredentialRefresh = (initializeResult: Record<string, unknown>) =>
  runtimeCapability(initializeResult, 'dev.openab/credentialRefresh') === true

// The skills credential names the turn's sender, whose personal skills the runtime
// re-syncs before each prompt.
const REFRESHED_CREDENTIALS = [
  'NUPHOS_TOKEN',
  'NUPHOS_PLAN_API_TOKEN',
  'NUPHOS_RUNTIME_SKILLS_TOKEN',
] as const

// OpenAB rewrites these as per-session files on every prompt, so a live agent
// reads the current value instead of the one its process env was spawned with.
export function sessionCredentials(env: Record<string, string> = {}) {
  return Object.fromEntries(REFRESHED_CREDENTIALS.filter((key) => env[key]).map((k) => [k, env[k]]))
}

// What OpenAB reads itself: credentials to refresh, and the folder it spawns the agent in.
function openabMeta({ env, workingDirectory: dir }: OpenAbSessionRuntime = {}) {
  const credentials = sessionCredentials(env)
  const meta = Object.keys(credentials).length > 0 ? { 'dev.openab/credentials': credentials } : {}

  return dir ? { ...meta, 'dev.openab/workingDir': dir } : meta
}

// claude-agent-acp reads `_meta.systemPrompt` on session/new and session/load:
// the object form is merged onto the `claude_code` preset, so `append` adds
// Nuphos's context without replacing Claude Code's own system prompt.
function claudeCodeOptions(runtime: OpenAbSessionRuntime | undefined): {
  claudeCode?: { options: Record<string, unknown> }
} {
  return runtime?.env ? { claudeCode: { options: { env: runtime.env } } } : {}
}

export function sessionMeta(
  systemPrompt: string | undefined,
  runtime: OpenAbSessionRuntime | undefined,
): Record<string, unknown> {
  if (runtime?.provider === 'codex') {
    return {
      _meta: {
        'dev.openab/permissionPolicy': 'relay',
        'ai.nuphos/runtimeAuthority': 2,
        ...openabMeta(runtime),
        ...(runtime.defaults ? { 'ai.nuphos/runtimeDefaults': runtime.defaults } : {}),
        'ai.nuphos/codex': {
          ...(systemPrompt ? { developerInstructions: systemPrompt } : {}),
          ...(runtime.env ? { env: runtime.env } : {}),
        },
      },
    }
  }
  // Agents behind the runtime's ACP shim get one shape, which the shim turns into
  // whatever each agent accepts (apps/runtime/image/acp-shim.mjs).
  if (runtime?.provider && runsBehindAcpShim(runtime.provider)) {
    return {
      _meta: {
        'dev.openab/permissionPolicy': 'relay',
        'ai.nuphos/runtimeAuthority': 2,
        ...openabMeta(runtime),
        ...(runtime.defaults ? { 'ai.nuphos/runtimeDefaults': runtime.defaults } : {}),
        'ai.nuphos/session': {
          ...(systemPrompt ? { systemPrompt } : {}),
          ...(runtime.env ? { env: runtime.env } : {}),
        },
      },
    }
  }
  const meta = {
    'dev.openab/permissionPolicy': 'relay',
    'ai.nuphos/runtimeAuthority': 2,
    ...openabMeta(runtime),
    ...(runtime?.defaults ? { 'ai.nuphos/runtimeDefaults': runtime.defaults } : {}),
    ...(systemPrompt ? { systemPrompt: { append: systemPrompt } } : {}),
    ...claudeCodeOptions(runtime),
  }

  return { _meta: meta }
}

export type PromptSessionContext = {
  mcpServers: AcpHttpMcpServer[]
  systemPrompt?: string
  runtime?: OpenAbSessionRuntime
  /** Changed standing instructions for this prompt only; the Codex adapter injects them. */
  instructionsUpdate?: string
  /** An end-to-end encrypted team's turn: the computer opens and seals it for this place. */
  e2e?: { teamId: string; conversationId: string; parentId?: string }
  /** Names this send, so a restarted runtime can tell whether its agent ever had it. */
  promptId?: string
}

// Re-presents the turn's session context on every prompt. OpenAB stores it for
// respawns and refreshes the live agent's credential files from it.
export function promptMeta(
  acknowledge: boolean,
  context: PromptSessionContext | undefined,
): Record<string, unknown> {
  const meta = {
    ...(acknowledge ? { 'ai.nuphos/acknowledgePrompt': true } : {}),
    ...(context
      ? {
          'dev.openab/sessionMeta': {
            ...(sessionMeta(context.systemPrompt, context.runtime)._meta as object),
            // Other agents read it in the prompt text.
            'ai.nuphos/instructionsUpdate':
              (context.runtime?.provider === 'codex' && context.instructionsUpdate) || undefined,
          },
          'dev.openab/mcpServers': context.mcpServers,
          'ai.nuphos/e2e': context.e2e,
          'ai.nuphos/promptId': context.promptId,
        }
      : {}),
  }

  return Object.keys(meta).length > 0 ? { _meta: meta } : {}
}

/**
 * Reads the pool-liveness flag a newer gateway reports on `session/resume`.
 * Gateway-side resume is bookkeeping and succeeds even when the pool has
 * evicted the inner agent session; when the field is absent (older gateway),
 * assume alive so behavior is unchanged.
 */
export function resumeSessionAlive(result: Record<string, unknown>): boolean {
  const meta = result._meta

  if (!meta || typeof meta !== 'object') return true

  return (meta as Record<string, unknown>)['dev.openab/sessionAlive'] !== false
}

/**
 * Build identity a stamped runtime reports on `initialize`
 * (`dev.openab/buildSha`, `dev.openab/adapterVersion`). Local/dev runtimes
 * omit the keys; absent values stay undefined so callers log only facts.
 */
export function runtimeBuildInfo(initializeResult: unknown): {
  buildSha?: string
  adapterVersion?: string
} {
  if (!initializeResult || typeof initializeResult !== 'object') return {}
  const capabilities = (initializeResult as Record<string, unknown>).agentCapabilities

  if (!capabilities || typeof capabilities !== 'object') return {}
  const meta = (capabilities as Record<string, unknown>)._meta

  if (!meta || typeof meta !== 'object') return {}
  const record = meta as Record<string, unknown>
  const buildSha = record['dev.openab/buildSha']
  const adapterVersion = record['dev.openab/adapterVersion']

  return {
    ...(typeof buildSha === 'string' && buildSha ? { buildSha } : {}),
    ...(typeof adapterVersion === 'string' && adapterVersion ? { adapterVersion } : {}),
  }
}

export function runtimeJobs(initializeResult: unknown): string[] {
  if (!initializeResult || typeof initializeResult !== 'object') return []
  const capabilities = (initializeResult as Record<string, unknown>).agentCapabilities

  if (!capabilities || typeof capabilities !== 'object') return []
  const meta = (capabilities as Record<string, unknown>)._meta

  if (!meta || typeof meta !== 'object') return []
  const jobs = (meta as Record<string, unknown>)['dev.openab/runtimeJobs']

  return Array.isArray(jobs) ? jobs.filter((job): job is string => typeof job === 'string') : []
}

/** Runtime acknowledgement selects the output owner among concurrent commands. */
export function acceptRuntimePrompt(pendingCalls: Map<number, PendingCall>, raw: unknown): void {
  if (!raw || typeof raw !== 'object') return
  const params = raw as { requestId?: number; sessionId?: string }
  const pending = params.requestId === undefined ? undefined : pendingCalls.get(params.requestId)

  if (pending?.sessionId === params.sessionId && pending?.accepted === false) {
    pending.accepted = true
    pending.onAccepted?.()
  }
}

export type PendingCallContext = Pick<
  PendingCall,
  'sessionId' | 'onTextDelta' | 'onAgentUpdate' | 'onPermissionRequest' | 'onAccepted' | 'accepted'
>
