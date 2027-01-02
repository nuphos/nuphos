import {
  claudeNotice,
  runtimeUsageExhaustedMessage,
  subscriptionRenewNotice,
  subscriptionRenewUrl,
} from '@/lib/claude-code-preview/acp-refusal-notice'
import { PROVIDER_REJECTED } from '@/lib/claude-code-preview/failure-words'
import { withOutdatedHint } from '@/lib/claude-code-preview/host-minimum-version'
import { turnFailureCause } from '@/lib/claude-code-preview/openab-acp-errors'
import { historyBeyondCompaction, userSetupFailure } from '@/lib/claude-code-preview/plain-failure'
import { outOfUsageUntilReset } from '@/lib/claude-code-preview/runtime-refusal'
import { runtimeLabel } from '@/lib/claude-code-preview/runtime-provider'
import { AppError } from '@/lib/errors'
import { notifyNudge } from '@/lib/push/notify'

import { getConversationBySessionId } from './db'
import { clearReplyFailed, pushTimelineEvent } from './db/participants'
import { agentConversations, conversationModel } from './db/shared'

import type { AgentConversation } from './db'
import type { Collection } from 'mongodb'

/** How long a Bot's owner, once told its agent is signed out, is not told again. */
const SIGNED_OUT_NOTICE_MS = 6 * 3_600_000

/** The one field this file keeps on a Bot: when its owner was last told it is signed out. */
const signedOutNotices = () =>
  agentConversations() as unknown as Collection<{ sessionId: string; signedOutNoticeAt?: Date }>

/**
 * #4179: a channel reply failed because the Bot is signed out, and its owner may not be in
 * that channel. They are told the way a Trigger paused for a sign-in tells its owner (#3195),
 * once, and not again for SIGNED_OUT_NOTICE_MS however often the channel wakes it.
 */
async function tellOwnerSignedOut(
  agent: AgentConversation,
  error: unknown,
  notify: typeof notifyNudge,
) {
  if (!agent.teamId) return
  const now = new Date()
  const claimed = await signedOutNotices().updateOne(
    {
      sessionId: agent.sessionId,
      $or: [
        { signedOutNoticeAt: { $exists: false } },
        { signedOutNoticeAt: { $lt: new Date(now.getTime() - SIGNED_OUT_NOTICE_MS) } },
      ],
    },
    { $set: { signedOutNoticeAt: now } },
  )

  if (claimed.modifiedCount === 0) return
  const name = agent.title || 'Nuphos agent'
  const renewUrl = subscriptionRenewUrl(error)

  // #7807: signed in, but on a Claude plan that has lapsed; signing in again does not help.
  if (renewUrl) {
    notify([agent.userId], {
      sessionId: agent.sessionId,
      teamId: agent.teamId,
      title: 'Bot’s Claude plan ended',
      body: `${name} could not reply in a channel. ${subscriptionRenewNotice(renewUrl)}`,
    })

    return
  }
  const label = agent.agentRuntime ? `${runtimeLabel(agent.agentRuntime)} ` : ''
  const reason = withOutdatedHint(`its ${label}sign-in is no longer valid.`, error)

  notify([agent.userId], {
    sessionId: agent.sessionId,
    teamId: agent.teamId,
    title: 'Bot signed out',
    body: `${name} could not reply in a channel: ${reason ?? ''} Sign the agent in again.`,
  })
}

/** When the agent's spent usage is back, if its runtime reports it. */
export async function usageResetsAtOf(
  agent: Pick<
    AgentConversation,
    'teamId' | 'userId' | 'runtimeId' | 'claudeCodePreview' | 'initialSessionConfig'
  >,
): Promise<string | undefined> {
  if (!agent.teamId || !agent.runtimeId) return undefined
  // Lazy so importing this does not pull in the runtime graph.
  const { usageResetsAt } = await import('@/lib/claude-code-preview/runtime-catalog')

  return usageResetsAt(agent.teamId, agent.userId, agent.runtimeId, conversationModel(agent))
}

/** How long after such a failure a post does not wake the agent: another try then finds it fixed or fails once more. */
const QUIET_MS = 10 * 60_000

/**
 * Whether the agent's last turn in the channel failed a moment ago as the next would: too long for
 * its model (#6296), until it is moved or its session is replaced, rejected by its provider, on a
 * runtime that is gone, or out of usage no wait of the queue ends. A post does not wake it to fail
 * again, and nothing has to clear the record for it to be woken. A person's post still tries the
 * last three: they may have fixed it, and they wait for an answer.
 */
export const lastTurnFailsAgain = (
  channel: Pick<AgentConversation, 'timelineEvents'>,
  agentId: string,
  fromAgent: boolean,
) =>
  channel.timelineEvents?.some(
    (event) =>
      event.kind === 'agent_reply_failed' &&
      event.agentId === agentId &&
      (event.cause === 'context_too_long' ||
        (fromAgent &&
          (event.cause === 'provider_rejected' ||
            event.cause === 'runtime_gone' ||
            event.cause === 'usage_limit'))) &&
      Date.now() - new Date(event.at).getTime() < QUIET_MS,
  ) === true

/**
 * An agent a post woke could not reply: the channel keeps one record per agent, the latest, so
 * moving the agent wakes it there again (wakeWhereReplyFailed). A signed-out Bot's owner is told.
 */
export async function noteReplyFailed(
  channelId: string,
  agentId: string,
  error: unknown,
  notify = notifyNudge,
  gaveUp = false,
) {
  // A limit that resets holds the queue instead, and the Bot's presence reads that,
  // until the queue gives up on it.
  const spent =
    Boolean(runtimeUsageExhaustedMessage(error)) && (gaveUp || !outOfUsageUntilReset(error))
  // A history beyond compaction has had its session replaced, so the next post must wake the agent.
  const cause =
    userSetupFailure(error) === 'context_too_long' && !historyBeyondCompaction(error)
      ? 'context_too_long'
      : spent
        ? 'usage_limit'
        : PROVIDER_REJECTED.test(claudeNotice(error) ?? '')
          ? 'provider_rejected'
          : error instanceof AppError && error.code === 'runtime_not_found'
            ? 'runtime_gone'
            : undefined

  try {
    await clearReplyFailed(channelId, agentId)
    await agentConversations().updateOne(
      { sessionId: channelId },
      {
        $push: pushTimelineEvent({
          kind: 'agent_reply_failed',
          at: new Date(),
          actorId: 'system',
          agentId,
          ...(cause && { cause }),
        }),
      },
    )
  } catch {
    // The failure itself is already logged; a lost record must not fail the post.
  }
  // A CLI that cannot start is not a sign-in to renew.
  if (userSetupFailure(error) === 'agent_cli_unstartable' || turnFailureCause(error) !== 'auth')
    return
  const agent = await getConversationBySessionId(agentId).catch(() => null)

  if (agent) await tellOwnerSignedOut(agent, error, notify).catch(() => undefined)
}
