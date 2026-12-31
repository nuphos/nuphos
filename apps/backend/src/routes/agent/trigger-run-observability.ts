import {
  claudeNotice,
  isProviderRefusal,
  isUpstreamRateLimit,
} from '@/lib/claude-code-preview/acp-refusal-notice'
import { turnFailureCause } from '@/lib/claude-code-preview/openab-acp-errors'
import { userSetupFailure } from '@/lib/claude-code-preview/plain-failure'
import { isRuntimeRefusal, resentAfter } from '@/lib/claude-code-preview/runtime-refusal'
import { errorTelemetryProperties } from '@/lib/observability'
import { captureException } from '@/lib/posthog'

import { traceAgentChatError, traceAgentChatEvent } from './trace'

import type { AgentRunTrace } from './types'
import type { HostRelease } from '@/lib/claude-code-preview/host-release'

/**
 * The provider's 403 for a plan that has ended (OpenCode Go: `The OpenCode Go subscription for this
 * API key's workspace has ended.`). Only its owner renewing the plan helps, so it is neither a usage
 * limit the queue waits out nor a sign-in; it is told apart here, for Error Tracking alone.
 */
const PROVIDER_SUBSCRIPTION_ENDED = /^The [^\n]*? subscription for [^\n]*? has ended\b/u

/**
 * The agent's own state or the user's own setup, which the app already names, or undefined
 * for a fault: busy (the message waits for the turn ahead), offline, out of usage, signed
 * out, a conversation too long for the model, a model the endpoint does not serve, an
 * agent CLI that cannot start, a computer that cannot reach the model API, a provider that
 * throttled the turn, a provider subscription that has ended, or any other refusal the
 * provider itself sent (its 4xx or 503, a quota or spend cap).
 * The state probe keeps the original failure as its cause.
 */
function agentState(error: unknown): string | undefined {
  if (isRuntimeRefusal(error)) return 'busy'
  const setup = userSetupFailure(error)

  if (setup) return setup
  for (const failure of [error, error instanceof Error ? error.cause : undefined]) {
    const cause = turnFailureCause(failure)

    if (cause !== 'other') return cause
    if (PROVIDER_SUBSCRIPTION_ENDED.test(claudeNotice(failure) ?? '')) return 'subscription_ended'
  }
  if (isUpstreamRateLimit(error)) return 'throttled'
  if (isProviderRefusal(error)) return 'provider_refused'

  return undefined
}

/**
 * Logs a trigger turn that did not run, and says whether it failed. A turn the queue sends again
 * (`resentAfter`: a busy runtime's refusal, an agent host away or offline, a failed account lookup, or an agent out of
 * usage that the queue waits out) is expected: a warning, and not a failure.
 */
export function recordTriggerRunFailure(
  error: unknown,
  trace: AgentRunTrace,
  source: string,
  runtime: { buildSha?: string; adapterVersion?: string; host?: HostRelease } = {},
  turn: { clientResendsRefusal?: boolean; waitsOutUsage?: boolean } = {},
): boolean {
  if (resentAfter(error, turn)) {
    traceAgentChatEvent('warn', 'agent.turn.requeued', trace, {
      source,
      ...errorTelemetryProperties(error),
    })

    return false
  }
  const state = agentState(error)
  const errorContext = {
    source,
    // Counted in the logs; only a fault goes to Error Tracking.
    agent_state: state ?? null,
    build_sha: runtime.buildSha ?? null,
    adapter_version: runtime.adapterVersion ?? null,
    ...(runtime.host ? { host_app: runtime.host.app, host_version: runtime.host.version } : {}),
  }

  traceAgentChatError('agent.trigger.request.error', error, trace, errorContext)
  if (state) return true
  captureException(error, {
    source: 'agent.trigger.request',
    distinctId: trace.userId,
    properties: {
      request_id: trace.requestId,
      session_id: trace.sessionId,
      team_id: trace.teamId,
      stream_id: trace.streamId,
      route: trace.route,
      ...errorContext,
    },
  })

  return true
}
