import { conversationTurnInFlight } from '@/lib/agent/run-admission'
import { logEvent } from '@/lib/observability'

import {
  runtimeBuildInfo,
  runtimeJobs,
  supportsPermissionRelay,
  supportsRuntimeAuthority,
} from './openab-acp-session'

import type { HostRelease } from './host-release'
import type { AcpHttpMcpServer, OpenAbAcpClient, OpenAbSessionUpdate } from './openab-acp-client'
import type { OpenAbSessionRuntime } from './openab-acp-session'
import type { OpenAbProvider } from './runtime-provider'

type RuntimeBuildInfo = ReturnType<typeof runtimeBuildInfo>

export type TeamPreviewClient = Pick<
  OpenAbAcpClient,
  | 'initialize'
  | 'getSessionExecutionState'
  | 'reclaimPrompt'
  | 'sessionRequests'
  | 'getRuntimeExecutionState'
  | 'runtimeLogin'
  | 'cancelRuntimeLogin'
  | 'runtimeLoginInput'
  | 'onRuntimeLoginFrame'
  | 'createSession'
  | 'loadSession'
  | 'getSessionConfigOptions'
  | 'setSessionConfigOption'
  | 'prompt'
  | 'cancel'
  | 'closeSession'
  | 'close'
  | 'onClosed'
  | 'onRetired'
  | 'onSessionUpdate'
  | 'onSessionPermission'
>

export type TeamRuntimeEndpoint = {
  runtimeId?: string
  provider?: OpenAbProvider
  url: string
  authKey: string
  /** Runs outside this cluster, so anything it is handed must be publicly reachable. */
  external?: boolean
  /** Where the runtime reaches this backend, when its host reported it. */
  backendUrl?: string
  /** The owner's own computer, reached through its tunnel; `authKey` then names the purpose. */
  local?: { userId: string; deviceId: string }
  /** The Nuphos that computer reports running, for error reports. */
  host?: HostRelease
  /** A hosted runtime that joined as a device is dialled here, not at `url`. */
  tunnelUrl?: string
}

export type TeamSession = {
  teamId: string
  conversationId: string
  /** Latest execution principal; MCP credentials and approvals are scoped here. */
  userId: string
  /** Durable conversation owner; owner-scoped checks must use this, not the actor. */
  conversationOwnerUserId?: string
  locale: string
  openabSessionId: string
  client: TeamPreviewClient
  /** The runtime this conversation was placed on; later turns stay on it. */
  endpoint: TeamRuntimeEndpoint
  /** Latest MCP declaration; re-presented on session/load after a reconnect. */
  mcpServers: AcpHttpMcpServer[]
  /** Nuphos context appended to Claude Code's system prompt; re-presented on load. */
  systemPrompt?: string
  /** Session-scoped environment and native skill files passed through ACP. */
  runtime?: OpenAbSessionRuntime
  /** When session/new or session/resume last handed the runtime this context. */
  contextDeliveredAt?: number
  /** Transcript subscription only; never used for session admission or UI. */
  autonomousTranscriptOpen?: boolean
  /** Runtime-reported lifecycle; tool traffic must never override it. */
  runtimeThreadStatus?: string
  runtimeProjectionObserved?: boolean
  /** ACP async-task id → the existing command card it belongs to. */
  asyncTaskToolCalls?: Map<string, string>
  stopObserving?: () => void
  /**
   * A resume outside a turn found the inner agent gone. Consumed by the next
   * prompt so the loss is reported instead of dying with the old process.
   */
  innerSessionLost?: boolean
  /** The lost transport a background re-attach is currently replacing. */
  reattaching?: TeamPreviewClient
  /** Outcome of the latest background re-attach; true once the session is back on the air. */
  reattached?: Promise<boolean>
  activeTurn?: { cancelled: boolean; client?: TeamPreviewClient }
}

/**
 * Whether this session is in use: a turn of its conversation in flight here, a
 * turn nobody has stopped, or an autonomous transcript waiting for its end. One
 * definition, because "is this session still in use" is the same question at a
 * reconnect and at the sweep that releases archived sessions (#5002).
 *
 * `activeTurn` alone is not that question: the runtime sets it at admission, and
 * a turn spends everything before that opening the session and packing its
 * prompt, which a 20-second sweep would otherwise close under it. The run is
 * registered before any of it.
 */
export const sessionWorking = (session: TeamSession): boolean =>
  session.activeTurn?.cancelled === false ||
  session.autonomousTranscriptOpen === true ||
  conversationTurnInFlight(session.conversationId)

/**
 * Ends the autonomous transcript on a terminal update; false when there is
 * nothing to end. A CLI that died between turns took its background work with
 * it, so its cause is still delivered with no transcript open — but not during
 * a prompt, which reports its own failure, nor right after an interruption
 * closed the transcript (clearing runtimeThreadStatus), which already said so.
 */
export function closeAutonomousTranscript(
  session: TeamSession,
  update: OpenAbSessionUpdate,
): boolean {
  const diedBetweenTurns =
    update.kind === 'interrupted' &&
    update.message !== undefined &&
    !session.activeTurn &&
    session.runtimeThreadStatus !== undefined

  if (!session.autonomousTranscriptOpen && !diedBetweenTurns) return false
  session.autonomousTranscriptOpen = false
  session.runtimeThreadStatus = update.kind === 'complete' ? 'idle' : undefined
  // Each close ends one assistant message headed "Resumed automatically";
  // which frame closed it tells a provider idle from a reattach (#704).
  if (update.kind === 'complete' || update.kind === 'interrupted')
    logEvent('info', 'agent.autonomous_segment.closed', {
      session_id: session.conversationId,
      team_id: session.teamId,
      kind: update.kind,
      reason: update.kind === 'interrupted' ? update.reason : undefined,
      provider_state: update.runtimeSnapshot?.providerState,
      thread_status: update.runtimeSnapshot?.providerDetails?.type,
    })

  return true
}

// ACP requires a cwd, but OpenAB ignores it: the agent runs in the runtime's
// `working_dir` (/workspace), or a conversation's chosen workspace via _meta.
export const RUNTIME_CWD = '/workspace'

export const MAX_PREVIEW_CONVERSATION_ID_LENGTH = 200

/** The runtime answered but lacks a capability this backend requires. */
export class RuntimeCapabilityError extends Error {
  override name = 'RuntimeCapabilityError'
}

/**
 * The route a runtime is dialled on: its url, and the tunnel when it joined as a device. A hosted
 * runtime keeps its url when it joins or leaves, so the url alone cannot tell one route from the
 * other; a connection or session made for one route is never reused for another.
 */
export const runtimeRoute = (endpoint: TeamRuntimeEndpoint) =>
  `${endpoint.url}|${endpoint.tunnelUrl ?? ''}`

const teamRuntimeKey = (teamId: string, endpoint: TeamRuntimeEndpoint) =>
  `${teamId}|${runtimeRoute(endpoint)}`

export function cancelActiveTeamTurn(session: TeamSession) {
  const turn = session.activeTurn

  if (!turn) return
  turn.cancelled = true
  if (turn.client) turn.client.cancel(session.openabSessionId)
}

export function createTeamRuntimeRegistry<Client extends TeamPreviewClient>(
  connect: (endpoint: TeamRuntimeEndpoint) => Promise<Client>,
  /** The moment a runtime is reachable again: a connection is up that replaces no silent one. */
  onConnected?: (teamId: string, endpoint: TeamRuntimeEndpoint) => void,
) {
  const runtimes = new Map<string, Promise<Client>>()
  const connectedAt = new Map<string, number>()
  const buildInfoByKey = new Map<string, RuntimeBuildInfo>()
  const jobsByKey = new Map<string, string[]>()
  // Retired for not answering. Waking on its replacement resends the turns that timed out, forever.
  const retired = new Set<string>()

  // One shared connection per (team, runtime endpoint) — a team may run on
  // several runtimes, each with its own transport.
  const acquire = (teamId: string, endpoint: TeamRuntimeEndpoint) => {
    const key = teamRuntimeKey(teamId, endpoint)
    const existing = runtimes.get(key)

    if (existing) return existing

    const connecting = connect(endpoint)
      .then(async (client) => {
        const buildInfo = await (async (): Promise<RuntimeBuildInfo> => {
          try {
            const initialized = await client.initialize()

            if (!supportsPermissionRelay(initialized)) {
              throw new RuntimeCapabilityError(
                'The OpenAB runtime does not support permission relay.',
              )
            }

            if (!supportsRuntimeAuthority(initialized)) {
              throw new RuntimeCapabilityError(
                'Update this agent before starting a chat: authoritative session state is unavailable.',
              )
            }

            jobsByKey.set(key, runtimeJobs(initialized))

            return runtimeBuildInfo(initialized)
          } catch (error) {
            client.close()
            throw error
          }
        })()

        // Version handshake (drift audit D1/D4): record what the deployed
        // runtime says it was built from, so image/source drift is an
        // observable fact instead of a silent gap.
        buildInfoByKey.set(key, buildInfo)
        logEvent('info', 'agent.openab_runtime.connected', {
          team_id: teamId,
          runtime_url: endpoint.url,
          build_sha: buildInfo.buildSha ?? null,
          adapter_version: buildInfo.adapterVersion ?? null,
        })
        connectedAt.set(key, Date.now())
        if (!retired.delete(key)) onConnected?.(teamId, endpoint)
        const evict = () => {
          if (runtimes.get(key) === connecting) {
            runtimes.delete(key)
            connectedAt.delete(key)
            buildInfoByKey.delete(key)
            jobsByKey.delete(key)
          }
        }

        client.onClosed(evict)
        client.onRetired(evict)
        client.onRetired(() => retired.add(key))

        return client
      })
      .catch((error: unknown) => {
        if (runtimes.get(key) === connecting) runtimes.delete(key)
        retired.delete(key) // It was away after all, so its next connection is a return.
        throw error
      })

    runtimes.set(key, connecting)

    return connecting
  }

  /** Connection observability for the runtime-status endpoint. */
  const connectionInfo = (
    teamId: string,
    runtimeUrls?: string[],
  ): { connected: boolean; connectedAtMs?: number } & RuntimeBuildInfo => {
    const prefix = `${teamId}|`
    let earliest: number | undefined
    let earliestKey: string | undefined

    for (const [key, at] of connectedAt) {
      if (
        !key.startsWith(prefix) ||
        (runtimeUrls && !runtimeUrls.includes(key.split('|')[1] ?? ''))
      )
        continue
      if (earliest === undefined || at < earliest) {
        earliest = at
        earliestKey = key
      }
    }

    return earliest === undefined
      ? { connected: false }
      : {
          connected: true,
          connectedAtMs: earliest,
          ...(earliestKey ? buildInfoByKey.get(earliestKey) : {}),
        }
  }

  /** Named jobs the connected runtime advertised on initialize. */
  const runtimeJobsOf = (teamId: string, endpoint: TeamRuntimeEndpoint): readonly string[] =>
    jobsByKey.get(teamRuntimeKey(teamId, endpoint)) ?? []

  return { acquire, connectionInfo, runtimeJobs: runtimeJobsOf }
}
