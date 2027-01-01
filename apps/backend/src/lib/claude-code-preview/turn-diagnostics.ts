import { turnDiagnosticsSchema } from '@/lib/agent/turn-diagnostics-schema'
import { AppError } from '@/lib/errors'
import { cutUnsealed } from '@/lib/identity/encryption'
import { RunHandoff } from '@/lib/lifecycle'
import { logEvent } from '@/lib/observability'
import { errorMessage } from '@/lib/observability-sanitize'
import { redactSecrets } from '@/lib/secrets/scan'

import { agentHostAway } from './openab-acp-connect'
import { OpenAbConnectionLostError, OpenAbRpcError } from './openab-acp-errors'

import type { PreviewToolStep } from './preview-transcript'
import type { TurnDiagnostics } from '@/lib/agent/turn-diagnostics-schema'

/** A backend deadline, with the actual configured window rather than a guessed default. */
export class OpenAbTimeoutError extends Error {
  constructor(
    message: string,
    readonly timeoutKind: 'inactivity' | 'progress' | 'call-deadline',
    readonly timeoutMs: number,
  ) {
    super(message)
    this.name = 'OpenAbTimeoutError'
  }
}

/** A failed read before prompt dispatch, with a safe message and the original diagnostic cause. */
export class RuntimeStateProbeError extends Error {
  private constructor(detail: string, cause: unknown) {
    super(`Could not check the agent's state: ${detail}`, { cause })
    this.name = 'RuntimeStateProbeError'
  }

  static async from(cause: unknown): Promise<RuntimeStateProbeError> {
    const { redacted } = await redactSecrets(errorMessage(cause))

    return new RuntimeStateProbeError(cutUnsealed(redacted, 2000), cause)
  }
}

/**
 * A connection that closed before the turn's prompt was sent, by the computer redialing its
 * tunnel (#8866) or a restart of the replica holding it (#5370): nothing reached the agent, so
 * it fails as an agent host away and the queue sends it again.
 */
export const lostBeforePrompt = (cause: unknown): unknown =>
  cause instanceof OpenAbConnectionLostError
    ? new AppError(
        409,
        'runtime_offline',
        'The agent’s connection closed before it took the message.',
        undefined,
        { cause },
      )
    : cause

/**
 * What a turn fails with when its state check before the prompt failed. A check
 * that got no answer in time fails as an agent host away, as the queue's own status
 * read does (queued-turn.ts): nothing was sent, so the queue sends it again, and tells
 * the sender why once the host has stayed away past its grace.
 */
export async function probeFailure(
  cause: unknown,
  sessionId: string,
  endpoint: { runtimeId?: string; provider?: string },
): Promise<unknown> {
  if (agentHostAway(cause) || cause instanceof OpenAbConnectionLostError) return cause
  if (!(cause instanceof OpenAbTimeoutError)) return await RuntimeStateProbeError.from(cause)
  logEvent('warn', 'agent.runtime_state.probe_timeout', {
    session_id: sessionId,
    runtime_id: endpoint.runtimeId ?? null,
    provider: endpoint.provider ?? 'claude-code',
    error: cause.message,
  })

  return new AppError(409, 'runtime_offline', 'The agent did not report its state in time.')
}

export type { TurnDiagnostics } from '@/lib/agent/turn-diagnostics-schema'

export async function turnDiagnostics(args: {
  streamId: string
  startedAt: number
  endedAt?: number
  lastOutputAt?: number
  runtimeId?: string
  buildSha?: string
  adapterVersion?: string
  error?: unknown
  aborted?: boolean
  toolSteps: PreviewToolStep[]
}): Promise<TurnDiagnostics> {
  const endedAt = args.endedAt ?? Date.now()
  const error = args.error instanceof RuntimeStateProbeError ? args.error.cause : args.error
  const message = error === undefined ? '' : errorMessage(error)
  // Older runtime wording proves the layer, not elapsed-time vs silence semantics.
  const runtimeTimeout = /Agent exceeded hard timeout \((\d+)s\)/u.exec(message)
  const lastTool = args.toolSteps.at(-1)
  let source: TurnDiagnostics['source'] = 'unknown'

  if (error === undefined || error instanceof OpenAbRpcError || runtimeTimeout) source = 'runtime'
  if (error instanceof OpenAbConnectionLostError) source = 'transport'
  if (error instanceof OpenAbTimeoutError) source = 'backend'
  if (args.aborted) source = 'abort'
  let timeoutKind: TurnDiagnostics['timeoutKind']
  let timeoutMs: number | undefined

  if (runtimeTimeout) {
    timeoutKind = 'runtime-reported-unknown'
    const reported = Number(runtimeTimeout[1]) * 1000

    timeoutMs = Number.isFinite(reported) ? reported : undefined
  }
  if (error instanceof OpenAbTimeoutError) {
    timeoutKind = error.timeoutKind
    timeoutMs = error.timeoutMs
  }
  let toolStatus: 'pending' | 'completed' | 'failed' = 'pending'

  if (lastTool?.output !== undefined) toolStatus = 'completed'
  if (lastTool?.errorText !== undefined) toolStatus = 'failed'

  return await turnDiagnosticsSchema.parseAsync({
    streamId: args.streamId,
    startedAt: new Date(args.startedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    elapsedMs: Math.max(0, endedAt - args.startedAt),
    lastOutputAt:
      args.lastOutputAt === undefined ? undefined : new Date(args.lastOutputAt).toISOString(),
    outputSilenceMs:
      args.lastOutputAt === undefined ? undefined : Math.max(0, endedAt - args.lastOutputAt),
    runtimeId: args.runtimeId,
    buildSha: args.buildSha,
    adapterVersion: args.adapterVersion,
    source,
    error: message || undefined,
    errorCode: error instanceof OpenAbRpcError ? error.code : undefined,
    timeoutKind,
    timeoutMs,
    lastTool: lastTool
      ? {
          toolCallId: lastTool.toolCallId,
          toolName: lastTool.toolName,
          status: toolStatus,
        }
      : undefined,
  })
}

/** Keep the observed build after a socket closes and evicts the live registry entry. */
export function createTurnDiagnostics(
  context: Pick<TurnDiagnostics, 'streamId' | 'runtimeId'> & { startedAt: number },
  observe: () => {
    buildSha?: string
    adapterVersion?: string
    toolSteps: () => PreviewToolStep[]
    aborted: boolean
  },
) {
  let lastOutputAt: number | undefined
  let build: { buildSha?: string; adapterVersion?: string } = {}
  const observation = () => {
    const current = observe()

    if (current.buildSha || current.adapterVersion) {
      build = { buildSha: current.buildSha, adapterVersion: current.adapterVersion }
    }

    return { ...current, ...build }
  }

  return {
    observe: observation,
    progress: () => {
      lastOutputAt = Date.now()
    },
    finish: (error?: unknown) => {
      const current = observation()

      return turnDiagnostics({
        ...context,
        ...current,
        toolSteps: current.toolSteps(),
        lastOutputAt,
        error,
      })
    },
  }
}

/** A handoff lets go of the stream only; the runtime keeps running the turn. */
export const cancels = (signal: AbortSignal) =>
  signal.aborted && !(signal.reason instanceof RunHandoff)
