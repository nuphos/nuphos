// The turn a person's answer to a question starts runs as that person: a
// teammate's answer or dismissal acts with the teammate's access, never the
// owner's, while it waits in the queue or for its agent too. The turn a browser
// hand-back starts follows the same rule.
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useConversationComputer } from '@/lib/test/doubles/conversation-computer'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { wakeOnHandBack } from './browser-hand-back'
import { answerDecision, dismissDecision } from './decision-answer'
import { deliverWaitingAnswers, forgetDeliveriesInFlight } from './deliver-waiting-answers'
import { systemSender } from './message-metadata'
import {
  buildPendingUserMessage,
  clearPendingUserMessages,
  enqueuePendingUserMessage,
} from './pending-messages'
import { startQueuedTurn } from './queued-turn'
import { installTurnRunner, resetTurnRunner } from './turn-runner'

import type { AgentConversation } from './db'
import type { InputRequest } from './db/pending-decision'
import type { TurnRunner } from './turn-runner'

const question: InputRequest = {
  id: 'q1',
  category: 'preference',
  question: 'Send the weekly summary?',
  options: ['Yes', 'No'],
  status: 'open',
} as InputRequest
const asker = {
  sessionId: 'asker',
  userId: 'owner',
  teamId: 'team',
  title: 'Weekly summary',
  firstMessage: 'Summarize my inbox',
  runtimeId: 'runtime',
  agentRuntime: 'claude-code',
  inputRequests: [question],
} as unknown as AgentConversation
const conversations: Record<string, Partial<AgentConversation>> = {
  asker,
  // Conversations a question can be `about`: the teammate may reply in one only.
  shared: { userId: 'owner', teamId: 'team' },
  private: { userId: 'owner', teamId: 'team' },
}
// Who may reply where, as `${userId} ${sessionId}`; the owner always may.
const replyAccess = new Set<string>()
const members = new Set(['owner', 'teammate'])
const runs: Parameters<TurnRunner['runAgentForTrigger']>[0][] = []
const updates: Record<string, unknown>[] = []
let waiting: unknown[] = []

useConversationChatRoute({
  resolveConversationChatRuntime: async () => ({ runtime: 'claude-code' }),
})
useIdentity({
  getTeamMembership: async (userId) => (members.has(userId) ? { role: 'MEMBER' } : null),
})
useConversationComputer({
  canReplyIn: async (conversation, userId) =>
    conversation.userId === userId ||
    replyAccess.has(`${userId} ${(conversation as { sessionId?: string }).sessionId}`),
})
useDb({
  db: () => ({
    collection: () => ({
      updateOne: async (_filter: Record<string, unknown>, update: Record<string, unknown>) => {
        updates.push(update)

        return { matchedCount: 1, modifiedCount: 1 }
      },
      findOne: async () => ({ inputRequests: [question] }),
      find: () => ({ toArray: async () => [] }),
    }),
  }),
})
useAgentDb({
  agentMessages: () => ({
    findOne: async () => null,
    find: () => ({ toArray: async () => [] }),
  }),
  getConversationBySessionId: async (sessionId) =>
    ({
      ...asker,
      sessionId,
      ...conversations[sessionId],
      ...(sessionId === 'asker' && waiting.length ? { waitingAnswers: waiting } : {}),
    }) as AgentConversation,
  getConversationWithMessages: async (sessionId) => ({
    conversation: { ...asker, sessionId },
    messages: [],
  }),
  appendConversationMessages: async () => true,
  bumpConversationActivity: async () => {},
})

const teammate = { id: 'teammate', displayName: 'Robin' }
const owner = { id: 'owner', displayName: 'Sam' }
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
const answer = (actor: typeof owner, about?: string[]) =>
  answerDecision({
    conversation: {
      ...asker,
      inputRequests: [{ ...question, ...(about ? { about } : {}) }],
    } as AgentConversation,
    requestId: 'q1',
    answer: { choices: ['Yes'] },
    actor,
    teamId: 'team',
  })
// Who each turn acted as, and for whom it ran.
const actedAs = () =>
  runs.map((run) => ({
    session: run.sessionId,
    userId: run.userId,
    owner: run.conversationOwnerUserId ?? run.userId,
    humanTurn: run.humanTurn === true,
  }))
const idle: Partial<TurnRunner> = {
  claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
  claimAgentRunForSession: async () => () => {},
  runAgentForTrigger: async (args) => {
    runs.push(args)

    return { status: 'completed' }
  },
}

beforeEach(() => {
  runs.length = 0
  updates.length = 0
  waiting = []
  replyAccess.clear()
  replyAccess.add('teammate asker')
  members.add('teammate')
  forgetDeliveriesInFlight()
  installTurnRunner(idle)
})
afterEach(async () => {
  resetTurnRunner()
  for (const session of ['asker', 'shared', 'private'])
    await clearPendingUserMessages('owner', session)
})

test("the owner's answer runs as the owner, as before", async () => {
  await answer(owner)
  await settle()

  expect(actedAs()).toEqual([
    {
      session: 'asker',
      userId: 'owner',
      owner: 'owner',
      humanTurn: false,
    },
  ])
})

test("a teammate's answer runs as the teammate, in the owner's conversation", async () => {
  await answer(teammate)
  await settle()

  expect(actedAs()).toEqual([
    {
      session: 'asker',
      userId: 'teammate',
      owner: 'owner',
      humanTurn: true,
    },
  ])
})

test('a teammate handing the browser back runs as the teammate', async () => {
  await wakeOnHandBack(asker, 'team', 3, 'teammate')
  await settle()

  expect(actedAs()).toEqual([
    { session: 'asker', userId: 'teammate', owner: 'owner', humanTurn: true },
  ])
})

test("a teammate's dismissal with a reason runs as the teammate", async () => {
  await dismissDecision({
    conversation: asker,
    requestId: 'q1',
    actor: teammate,
    teamId: 'team',
    reason: 'Send it to everyone instead',
  })
  await settle()

  expect(actedAs()).toMatchObject([{ session: 'asker', userId: 'teammate', humanTurn: true }])
})

test("a teammate's answer queued behind a busy turn keeps the teammate and runs apart from the owner's notices", async () => {
  installTurnRunner({
    ...idle,
    claimAgentRunOrEnqueue: async (args) => {
      await enqueuePendingUserMessage(args.userId, args.sessionId, {
        ...args.message,
        actorUserId: args.message.actorUserId ?? args.userId,
      })

      return { mode: 'queued' }
    },
  })
  await enqueuePendingUserMessage('owner', 'asker', {
    ...buildPendingUserMessage({
      renderedText: 'CI passed',
      source: 'agent.resource',
      actorUserId: 'owner',
      metadata: systemSender({ kind: 'nuphos', subkind: 'ci' }, 'Nuphos'),
    }),
  })
  await answer(teammate)
  await startQueuedTurn('owner', 'asker')
  await startQueuedTurn('owner', 'asker')

  expect(actedAs()).toMatchObject([
    { userId: 'owner', humanTurn: false },
    { userId: 'teammate', owner: 'owner', humanTurn: true },
  ])
  expect(runs.map((run) => run.messages.map((m) => m.parts[0]))).toMatchObject([
    [{ text: 'CI passed' }],
    [{ text: expect.stringContaining('Answered by: "Robin", a teammate') }],
  ])
})

test("a teammate's answer kept for an agent that was away is redelivered as the teammate", async () => {
  waiting = [
    {
      requestId: 'q1',
      cause: 'offline',
      message: {
        ...buildPendingUserMessage({
          renderedText: 'Your question (requestId q1) was answered.',
          source: 'agent.resource',
          actorUserId: 'teammate',
          metadata: systemSender({ kind: 'nuphos', subkind: 'decision' }, 'Nuphos'),
        }),
        answers: question,
      },
    },
  ]
  await deliverWaitingAnswers('asker')
  await settle()

  expect(actedAs()).toMatchObject([{ session: 'asker', userId: 'teammate', humanTurn: true }])
})

test('a teammate who lost access before the turn started gets no turn, and the question is open again', async () => {
  installTurnRunner({
    ...idle,
    claimAgentRunOrEnqueue: async (args) => {
      await enqueuePendingUserMessage(args.userId, args.sessionId, args.message)

      return { mode: 'queued' }
    },
  })
  await answer(teammate)
  // Removed from the conversation while the answer waited.
  replyAccess.delete('teammate asker')
  await startQueuedTurn('owner', 'asker')

  expect(runs).toHaveLength(0)
  expect(updates.at(-1)).toMatchObject({ $push: { inputRequests: { $each: [{ id: 'q1' }] } } })
})

test('a teammate who left the team gets no turn either', async () => {
  installTurnRunner({
    ...idle,
    claimAgentRunOrEnqueue: async (args) => {
      await enqueuePendingUserMessage(args.userId, args.sessionId, args.message)

      return { mode: 'queued' }
    },
  })
  await answer(teammate)
  members.delete('teammate')
  await startQueuedTurn('owner', 'asker')

  expect(runs).toHaveLength(0)
})

test("a teammate's answer tells only the conversations it is about that they may reply in, as them", async () => {
  replyAccess.add('teammate shared')
  await answer(teammate, ['shared', 'private'])
  await settle()

  expect(actedAs()).toMatchObject([
    { session: 'asker', userId: 'teammate', humanTurn: true },
    { session: 'shared', userId: 'teammate', owner: 'owner', humanTurn: true },
  ])
})
