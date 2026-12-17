import { randomUUID } from 'node:crypto'

import { cleanUpArchived } from '@/lib/agent/archive-cleanup'
import { getSessionBypass, setSessionBypass } from '@/lib/agent/auto-mode/store'
import { wakeOfflineBox } from '@/lib/agent/devices/box-wake'
import { resolveConversationChatRuntime } from '@/lib/claude-code-preview/conversation-chat-route'
import { fallBackBeforeTurn } from '@/lib/claude-code-preview/runtime-fallback'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import { logError } from '@/lib/observability'

import { withBotDm } from './bot-dm-record'
import {
  getConversationBySessionId,
  recordAgentEvent,
  setConversationArchived,
  setConversationParent,
} from './db'
import { isChannel } from './db/channels'
import { relatedQuestionsNote } from './db/pending-decision'
import { entityLink } from './entity-link'
import { prepareThread } from './thread-delegation'

import type { AgentConversation } from './db'
import type { ThreadModelPick } from './thread-runtime'

export { delegationThreadId } from './thread-delegation'

export type ThreadActor = { userId: string; teamId: string; sessionId: string; locale: string }
export type ThreadTurn = ThreadActor & {
  targetSessionId: string
  messageId: string
  prompt: string
}

export async function authorizeThreadActor(actor: ThreadActor): Promise<AgentConversation> {
  const source = await getConversationBySessionId(actor.sessionId)

  if (
    !source ||
    source.userId !== actor.userId ||
    source.teamId !== actor.teamId ||
    !(await getTeamMembership(actor.userId, actor.teamId))
  ) {
    throw new Error('Thread tools require your own conversation in a team you still belong to.')
  }

  return source
}

export async function authorizeThreadDelivery(
  data: ThreadActor & { targetSessionId: string },
): Promise<{ source: AgentConversation; target: AgentConversation }> {
  const source = await authorizeThreadActor(data)
  const target = await getConversationBySessionId(data.targetSessionId)

  if (
    !target ||
    target.sessionId === source.sessionId ||
    target.userId !== data.userId ||
    target.teamId !== data.teamId
  ) {
    throw new Error('Target must be another conversation you own in this team.')
  }
  if (isChannel(target)) throw new Error('A channel has no agent of its own to message.')

  return { source, target }
}

function receipt(
  actor: ThreadActor,
  messageId: string,
  { status, target }: Awaited<ReturnType<typeof startThreadTurn>>,
) {
  return {
    status,
    threadId: target.sessionId,
    ...entityLink('thread', target.sessionId),
    messageId,
    // Where this message runs, which the chat shows on its card.
    ...(target.agentRuntime ? { agentRuntime: target.agentRuntime } : {}),
    ...(target.runtimeLabel ? { runtimeLabel: target.runtimeLabel } : {}),
    _links: { web: `/teams/${actor.teamId}/agent/${target.sessionId}` },
  }
}

export async function createAgentThread(
  actor: ThreadActor,
  prompt: string,
  title: string,
  pick: ThreadModelPick & { runtimeId?: string; requestId?: string } = {},
) {
  const source = await authorizeThreadActor(actor)
  const { threadId, messageId } = await prepareThread(actor, source, prompt, title, pick)
  const started = await startThreadTurn({ ...actor, targetSessionId: threadId, messageId, prompt })

  return { ...receipt(actor, messageId, started), sourceThreadId: actor.sessionId }
}

export async function sendAgentThreadMessage(actor: ThreadActor, threadId: string, prompt: string) {
  const data = { ...actor, targetSessionId: threadId, messageId: randomUUID(), prompt }
  const sent = receipt(actor, data.messageId, await startThreadTurn(data))

  return withBotDm(actor, threadId, prompt, sent)
}

/** The agents the owner can run a thread on, each with its readiness and usage. */
export async function listThreadRuntimes(actor: ThreadActor) {
  const source = await authorizeThreadActor(actor)
  const { threadRuntimes } = await import('./thread-runtime')

  return threadRuntimes(actor, source.runtimeId)
}

type TaskChange = { fullAccess?: boolean; runtimeId?: string } & ThreadModelPick
type TaskChanged = {
  threadId: string
  mode?: 'full_access' | 'auto'
  runtime?: Awaited<
    ReturnType<
      typeof import('@/lib/claude-code-preview/conversation-runtime-move').moveConversationRuntime
    >
  >
  model?: ThreadModelPick
  appliesFrom?: 'next_turn'
}

/**
 * Controls for a conversation the actor owns: its permission mode, never more
 * than this conversation has, and the agent it runs on. A Task under a Bot takes
 * its credentials and its permission mode from its topmost parent
 * (credentialSource), so neither can be changed on the Task. On itself, only the
 * model settings change, from its next turn.
 */
export async function updateThread(
  actor: ThreadActor,
  threadId: string,
  change: TaskChange,
): Promise<TaskChanged> {
  if (threadId === actor.sessionId)
    return { threadId, model: await updateOwnModel(actor, change), appliesFrom: 'next_turn' }
  const { target } = await authorizeThreadDelivery({ ...actor, targetSessionId: threadId })

  if (change.fullAccess && !(await getSessionBypass(actor.sessionId, actor.userId))) {
    throw new Error('Only a conversation in Full Access can give a thread Full Access.')
  }
  // First, so a Task under a Bot is refused before anything else changes.
  if (change.fullAccess !== undefined) {
    await setSessionBypass(threadId, actor.userId, change.fullAccess)
    recordAgentEvent({
      conversationId: threadId,
      userId: actor.userId,
      event: change.fullAccess ? 'auth.bypass_enabled' : 'auth.bypass_disabled',
      data: { sourceSessionId: actor.sessionId },
    })
  }
  const { assertThreadRuntime, setThreadModel } = await import('./thread-runtime')

  await assertThreadRuntime(actor, change.runtimeId)
  const { moveConversationRuntime } =
    await import('@/lib/claude-code-preview/conversation-runtime-move')
  const by = {
    actorId: actor.userId,
    agentSessionId: actor.sessionId,
    via: 'update_thread',
  } as const
  const runtime = change.runtimeId
    ? await moveConversationRuntime(target, change.runtimeId, actor.userId, { by })
    : undefined
  // Apply any explicit choice after the move has preserved compatible settings.
  const model = await setThreadModel(threadId, actor.userId, change, by)

  return {
    threadId,
    ...(change.fullAccess === undefined
      ? {}
      : { mode: change.fullAccess ? 'full_access' : 'auto' }),
    ...(runtime ? { runtime } : {}),
    ...(model ? { model } : {}),
  }
}

async function updateOwnModel(actor: ThreadActor, change: TaskChange) {
  if (change.fullAccess !== undefined || change.runtimeId)
    throw new Error(
      'A conversation cannot change its own permission mode or agent: only its model, effort or fast mode.',
    )
  const self = await authorizeThreadActor(actor)
  const pick = Object.fromEntries(
    Object.entries({ model: change.model, effort: change.effort, fast: change.fast }).filter(
      ([, value]) => value,
    ),
  )
  const { queueOwnSessionConfig } = await import('@/lib/claude-code-preview/own-session-config')

  return await queueOwnSessionConfig(self, pick, {
    actorId: actor.userId,
    agentSessionId: actor.sessionId,
    via: 'update_thread',
  })
}

/**
 * Answered before any receipt: a target whose agent cannot run, removed, signed
 * out or offline, is the sender's error now rather than a "started" that never runs.
 */
async function assertTargetCanRun(target: AgentConversation): Promise<void> {
  try {
    await resolveConversationChatRuntime(target.teamId, target, { userId: target.userId })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const box =
      error instanceof AppError &&
      error.code === 'runtime_offline' &&
      (await wakeOfflineBox(target.runtimeId))

    throw new Error(
      box
        ? 'The target thread runs on a computer that is resuming now. Resend in about a minute.'
        : `The target thread cannot run: ${reason} Move it to a running agent with update_task runtimeId, then resend.`,
      { cause: error },
    )
  }
}

// An idle target starts its turn in this process. A busy one queues the message,
// which runs once that turn releases the session. Returns which happened; a
// message that then does not run is reported to its sender by runTurn.
export async function startThreadTurn(data: ThreadTurn) {
  const { source, target: delivered } = await authorizeThreadDelivery(data)
  // A thread's turn acts as its owner.
  const target = await fallBackBeforeTurn(delivered, delivered.userId)

  await assertTargetCanRun(target)
  // Lazy so importing the tools does not pull in the route graph.
  const { startConversationTurn } = await import('./conversation-turn')
  const prompt = data.prompt + relatedQuestionsNote(target, data.sessionId, 'sub-agent thread')
  const { status, run } = await startConversationTurn(data, target, prompt, 'agent.thread', {
    version: 1,
    sender: {
      type: 'agent',
      id: data.sessionId,
      displayName: source.title || 'Nuphos agent',
      ...(source.agentRuntime ? { agentRuntime: source.agentRuntime } : {}),
    },
    source: 'agent.thread',
    sourceSessionId: data.sessionId,
    sentAt: new Date().toISOString(),
  })

  run.catch((error: unknown) => {
    logError('agent.thread.turn_failed', error, {
      session_id: data.targetSessionId,
      source_session_id: data.sessionId,
      message_id: data.messageId,
    })
  })

  return { status, run, target }
}

export async function setAgentThreadParent(
  actor: ThreadActor,
  threadId: string,
  parentThreadId: string | null,
) {
  await authorizeThreadActor(actor)
  const result = await setConversationParent(threadId, actor.userId, actor.teamId, parentThreadId)

  if (result === 'not_found') throw new Error('Thread must be a conversation you own in this team.')
  if (result === 'invalid_parent') {
    throw new Error(
      'Parent must be another conversation you own in this team, and not one nested below the thread.',
    )
  }

  return { threadId, parentThreadId }
}

/** Archive or restore an owned conversation in the actor's team, including this one. */
export async function setAgentThreadArchived(
  actor: ThreadActor,
  threadId: string,
  archived: boolean,
) {
  await authorizeThreadActor(actor)
  const target = await getConversationBySessionId(threadId)

  if (!target || target.userId !== actor.userId || target.teamId !== actor.teamId) {
    throw new Error('Target must be a conversation you own in this team.')
  }
  await setConversationArchived(threadId, archived, {
    source: 'archive_thread',
    userId: actor.userId,
    agentSessionId: actor.sessionId,
  })
  if (archived) await cleanUpArchived([threadId])

  return { threadId, archived, _links: { web: `/teams/${actor.teamId}/agent/${threadId}` } }
}
