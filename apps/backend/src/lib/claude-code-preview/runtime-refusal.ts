import { getAgentDevice } from '@/lib/agent/devices/store'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

import { CodexTurnFailedError, withoutFailureNotice } from './codex-turn-failure'
import { hostUpdateHint } from './host-minimum-version'
import { agentHostAway } from './openab-acp-connect'
import { claudeNotice, runtimeUsageExhaustedMessage, turnFailureCause } from './openab-acp-errors'

import type { LocalAgentRef } from '@/lib/agent/devices/local-runtime/address'
import type { AgentDevice } from '@/lib/agent/devices/store'

/**
 * The runtime will not take this message now: admission saw it busy, or another
 * turn (a delegated thread, a background-task continuation) took it after
 * admission. Clients that resend keep the message and send it again.
 */
export const refusal = (label: string) => new AppError(409, 'runtime_not_accepting_message', label)

export const isRuntimeRefusal = (error: unknown) =>
  error instanceof AppError && error.code === 'runtime_not_accepting_message'

/**
 * No wait ends these: Anthropic holds the account until its holder verifies it, and an OpenRouter
 * key past its total limit has no reset, unlike a daily, weekly or monthly one.
 */
const NEVER_RESETS =
  /^(?:(?:API Error: )?Your account can['’]t receive replies from Claude\b|(?:The model provider refused the request: )?(?:Key limit exceeded \(total limit\)|(?:This request requires more credits|Prompt tokens limit exceeded)\b.*\badjust the key['’]s total limit\b))/u

/** Out of usage that the allowance resetting ends. */
export const outOfUsageUntilReset = (error: unknown) =>
  Boolean(runtimeUsageExhaustedMessage(error)) && !NEVER_RESETS.test(claudeNotice(error) ?? '')

/**
 * The provider's own words behind an adapter's refusal: Codex reports them as a failed
 * turn, every other agent as the notice after `Internal error: `.
 */
const providerNotice = (error: unknown) =>
  error instanceof CodexTurnFailedError ? error.notice : claudeNotice(error)

/**
 * The provider's own 429, in the form each adapter reports it: Claude Code's `API Error: <status>`
 * and Codex's last retry status. Anchored, because a notice that merely quotes a 429 — an MCP
 * server's upstream failure, a count — is a failure of the turn's work, not a refusal to run it.
 */
const PROVIDER_RATE_LIMIT = /^(?:API Error: 429\b|exceeded retry limit, last status: 429\b)/u

/**
 * The errors of turns that answered, thought or ran a tool before they failed. The queues above a
 * turn see nothing but its error, so `resentAfter` remembers for them what the turn told it.
 * Kept beside the error rather than on it, so nothing of this leaks into what a client is shown.
 */
const produced = new WeakSet<object>()

const turnProduced = (error: unknown) =>
  error !== null && typeof error === 'object' && produced.has(error)

/** What a turn made before it failed: its answer, its thinking, and how many tools it ran. */
type TurnOutput = { text: string; reasoning: string; tools: number }

/**
 * Whether it made anything at all. The adapters stream their own failure notice as the turn's
 * last text chunk, so a turn whose only text is that notice answered nothing.
 */
const turnMade = (error: unknown, made: TurnOutput) =>
  Boolean(withoutFailureNotice(made.text, error) || made.reasoning || made.tools)

/** Exported for the tests that stand in for a turn; a turn says so through `resentAfter`. */
export const markTurnProduced = (error: unknown) => {
  if (error !== null && typeof error === 'object') produced.add(error)
}

/**
 * The provider still answered 429 after the agent's own retries, and refused the turn rather than
 * giving up on one of its calls: like a busy runtime, it passes. Claude Code reports a 429 from
 * any model call in the turn, so one that arrives after the turn has already answered or run a
 * tool is not a refusal to run it — sending that turn again replays its whole message and runs
 * its tools a second time, so it is recorded like any other failure (#5115).
 */
export const providerRateLimited = (error: unknown) =>
  !turnProduced(error) && PROVIDER_RATE_LIMIT.test(providerNotice(error) ?? '')

/** A turn the runtime or its provider will take later: a busy runtime, or a provider rate limit. */
export const refusedForNow = (error: unknown) =>
  isRuntimeRefusal(error) || providerRateLimited(error)

/**
 * Whether the queue sends this turn again, so it is not recorded: a refusal for a
 * client that resends, an agent host away or offline or a provider rate limit that the
 * conversation queue waits for, or an agent out of usage that a queued turn waits for.
 * A direct send says so at once. `made` is what the turn made before it failed; only a provider
 * rate limit reads it, because only that one claims the turn never ran.
 */
export const resentAfter = (
  error: unknown,
  turn: {
    clientResendsRefusal?: boolean
    waitsOutUsage?: boolean
    queued?: unknown
    direct?: boolean
  },
  made?: TurnOutput,
) => {
  if (made && turnMade(error, made)) markTurnProduced(error)

  return (
    ((turn.clientResendsRefusal || Boolean(turn.queued)) && isRuntimeRefusal(error)) ||
    ((turn.waitsOutUsage || (Boolean(turn.queued) && !turn.direct)) &&
      outOfUsageUntilReset(error)) ||
    (Boolean(turn.clientResendsRefusal) &&
      (agentHostAway(error) || turnFailureCause(error) === 'offline' || providerRateLimited(error)))
  )
}

/**
 * What the client hears about a refused turn that came from, or went back to,
 * the session queue: that the message waits there, not that it was refused.
 */
export const queuedRefusal = (error: unknown, requeued: boolean) =>
  requeued
    ? new AppError(409, 'message_queued', 'Your message waits for the turn ahead', undefined, {
        cause: error,
      })
    : error

/**
 * A failed turn on a computer below the support floor says so: the error is the one thing every
 * client shows, old ones included. A newer release alone is no cause: most failures, a timeout
 * among them, are not fixed by updating. A refusal stays as it is,
 * and so does a sign-in or usage failure, whose fix is not an update.
 */
export async function noteOutdated(
  error: unknown,
  local: { userId: string; deviceId: string } | undefined,
): Promise<void> {
  if (!local || !(error instanceof Error) || isRuntimeRefusal(error)) return
  if (['auth', 'usage_limit'].includes(turnFailureCause(error))) return
  const hint = await runtimePresenceStore()
    .get(local.userId, local.deviceId)
    .then(async (presence) => {
      const device = await getAgentDevice(local.userId, local.deviceId).catch(() => null)

      return hostUpdateHint(presence, device?.label)
    })
    .catch(() => undefined)

  if (hint) error.message += `${/[.!?]$/u.test(error.message) ? '' : '.'}\n\n${hint}`
}

/** The message waits in the session queue: the expected outcome, not a failure. */
export const isMessageQueued = (error: unknown) =>
  error instanceof AppError && error.code === 'message_queued'

/** Which check found the runtime gone. Logged only: the answer stays the same for every one. */
export type RuntimeGoneReason =
  | 'invalid_id'
  | 'not_member'
  | 'not_owner'
  | 'pending_removal'
  | 'no_access'
  | 'not_kept'
  | 'not_listed'

export type RuntimeKind = 'computer_agent' | 'added_agent' | 'box' | 'remote'

/** A local runtime's kind; whether it runs on a Box is known only once its device is read. */
export const localRuntimeKind = (
  ref: Pick<LocalAgentRef, 'instanceId'>,
  device?: Pick<AgentDevice, 'box'>,
): RuntimeKind => {
  if (device?.box) return 'box'

  return ref.instanceId ? 'added_agent' : 'computer_agent'
}

/**
 * The conversation's runtime is not in the workspace any more, or not for this person: only
 * moving it helps. Removal and lost access read the same, so a computer no longer shared with
 * them is not revealed to still exist. The check that decided it goes to the log instead.
 */
export const runtimeGone = (why?: {
  reason: RuntimeGoneReason
  teamId: string
  runtimeId: string
  kind?: RuntimeKind
  purpose?: 'transport' | 'steer' | 'control' | 'login'
}) => {
  if (why)
    logEvent('info', 'agent.runtime.not_found', {
      reason: why.reason,
      team_id: why.teamId,
      runtime_id: why.runtimeId,
      runtime_kind: why.kind,
      purpose: why.purpose,
    })

  return new AppError(
    404,
    'runtime_not_found',
    'This runtime is no longer available to you. It was removed, or the computer it runs on is no longer shared with you. Move this conversation to another runtime to continue.',
  )
}
