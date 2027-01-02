import { config } from '@/config'
import { resolveConversationChatRuntime } from '@/lib/claude-code-preview/conversation-chat-route'
import { agentHostAway } from '@/lib/claude-code-preview/openab-acp-connect'
import { OpenAbConnectionLostError } from '@/lib/claude-code-preview/openab-acp-errors'
import { accountUnchecked, isRuntimeRefusal } from '@/lib/claude-code-preview/runtime-refusal'
import { AppError } from '@/lib/errors'

import type { AgentConversation } from './db'
import type { PendingUserMessage } from './pending-messages'

// A computer's tunnel redials for about 20s after it drops, so a turn that finds it
// offline waits in the queue. One still failing after this will not pass soon; its
// senders are told. A failed account lookup waits in the queue too, for longer.
const OFFLINE_GRACE_MS = config.agent.turnOfflineGraceMs
const LOOKUP_QUICK_MS = 30_000
const LOOKUP_MAX_WAIT_MS = 2 * 60_000

const waitedMs = (since?: string) => (since ? Date.now() - Date.parse(since) : 0)

/** Whether `message` has waited on its computer for less than the grace. */
export const withinOfflineGrace = (message: PendingUserMessage) =>
  waitedMs(message.offlineSince) < OFFLINE_GRACE_MS

/**
 * When to try a failed account lookup again: at once while the failure is new, then after as
 * long as it has lasted, up to two minutes. Each try reads the whole history.
 */
function lookupRetryAfter(since?: string): string | undefined {
  const waited = waitedMs(since)

  if (waited < LOOKUP_QUICK_MS) return undefined

  return new Date(Date.now() + Math.min(waited, LOOKUP_MAX_WAIT_MS)).toISOString()
}

/**
 * Since when a send has waited for its computer, when the connection closed before its prompt
 * (`lostBeforePrompt`, the only `runtime_offline` with that cause) and the grace has not passed.
 */
export const lostSendSince = (error: unknown, message?: PendingUserMessage) =>
  message &&
  error instanceof AppError &&
  error.code === 'runtime_offline' &&
  error.cause instanceof OpenAbConnectionLostError &&
  withinOfflineGrace(message)
    ? (message.offlineSince ?? new Date().toISOString())
    : undefined

/**
 * What a turn that found its computer away or its account lookup failing waits on, if it
 * should wait more. The two are timed apart, so a long lookup wait leaves the computer its
 * own grace; a computer found away keeps the lookup's start. `uncheckedSince` goes on the
 * requeued message, the rest to the requeue.
 */
export function waitingOn(error: unknown, message: PendingUserMessage) {
  const now = new Date().toISOString()

  if (accountUnchecked(error)) {
    const uncheckedSince = message.uncheckedSince ?? now

    return waitedMs(uncheckedSince) < config.agent.accountLookupGraceMs
      ? { uncheckedSince, retryAfter: lookupRetryAfter(uncheckedSince) }
      : undefined
  }
  if (!agentHostAway(error) || !withinOfflineGrace(message)) return undefined

  return { offlineSince: message.offlineSince ?? now, uncheckedSince: message.uncheckedSince }
}

// Timed out, too early, rate limited: each passes with time, however long it takes.
const RETRYABLE_STATUS = new Set([408, 425, 429])

/**
 * A send that failed to start waits for another try when the failure can pass:
 * a busy or rate-limited runtime. Anything else, other 409s included
 * (an agent that is disabled or signed out, a declined computer), never will, so
 * its sender is told instead of the queue being held behind it.
 */
export const mayStartLater = (error: unknown) =>
  isRuntimeRefusal(error) || (error instanceof AppError && RETRYABLE_STATUS.has(error.status))

/**
 * A server error or an offline computer usually passes within moments. It is retried
 * only for the grace a reconnecting computer gets, as `runTurn` does; then the sender is told.
 */
export const passesSoon = (error: unknown) =>
  !(error instanceof AppError) || error.status >= 500 || error.code === 'runtime_offline'

/** The computer is connected and does not report the agent; the error's message says why. */
export const isAgentUnreported = (error: unknown) =>
  error instanceof AppError && (error.details as { cause?: unknown })?.cause === 'agent_unreported'

/** The refusal for a computer that is connected without this agent; undefined otherwise. */
export async function absentAgentError(target: AgentConversation): Promise<AppError | undefined> {
  if (!target.teamId) return undefined
  try {
    await resolveConversationChatRuntime(target.teamId, target, { purpose: 'control' })
  } catch (error) {
    if (error instanceof AppError && isAgentUnreported(error)) return error
  }

  return undefined
}

/** A thread whose runner started may have acted. One the host never took did not. */
export const undeliveredLead = (source: string, started: boolean, error: unknown) =>
  source === 'agent.thread' && started && !agentHostAway(error) ? 'could not finish' : 'did not run'
