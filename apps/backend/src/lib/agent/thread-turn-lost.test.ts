import { afterEach, beforeEach, expect, test } from 'bun:test'

import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { startConversationTurn } from './conversation-turn'
import { systemSender } from './message-metadata'
import { clearPendingUserMessages } from './pending-messages'
import { listPendingUserMessages } from './pending-queue'
import { startThreadTurn } from './thread-bridge'
import { installTurnRunner, resetTurnRunner } from './turn-runner'
import { FAILED_UNSEEN, FINISHED_UNSEEN, LOST_TURN, NEVER_DELIVERED } from './lost-turn'
import { noteLostTurn, requeuedAfter, settleLostTurn } from './undelivered-send'

import type { AgentConversation, AgentCredentialAccess } from './db'
import type { PendingUserMessage } from './pending-messages'
import type { ThreadTurn } from './thread-bridge'
import type { TurnRunner } from './turn-runner'
import type { TeamSession } from '@/lib/claude-code-preview/team-openab-runtime'
import type * as dbActual from '@/lib/db'

const data: ThreadTurn = {
  userId: 'owner',
  teamId: 'team',
  sessionId: 'parent',
  targetSessionId: 'child',
  messageId: 'delivery',
  prompt: 'run the tests',
  locale: 'en',
}
const conversation = {
  userId: 'owner',
  teamId: 'team',
  title: 'Child',
  firstMessage: 'Original task',
  credentialAccess: { awsRoleIds: [] } as unknown as AgentCredentialAccess,
  agentRuntime: 'claude-code',
  runtimeId: 'runtime',
} as AgentConversation
const runs: Parameters<TurnRunner['runAgentForTrigger']>[0][] = []
let released = 0
let finishReasons: (string | undefined)[] = []

useIdentity({
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
useConversationChatRoute({
  resolveConversationChatRuntime: async () => ({ runtime: 'claude-code' }),
})
// The questions put back on a conversation's open list.
const reopened: unknown[] = []

// The chat a wake is about, and its newest post, where a test has one.
let chat: { kind: 'channel'; teamId: string; userId: string; messageCount: number } | undefined
let newest: unknown

useDb({
  db: (() => ({
    collection: () => ({
      // Every Trigger here is live.
      findOne: async (filter: { sessionId?: string }) =>
        filter.sessionId === 'ops' ? chat : { _id: 'trigger' },
      updateOne: async (
        _filter: unknown,
        update: { $push?: { inputRequests?: { $each: [] } } },
      ) => {
        reopened.push(...(update.$push?.inputRequests?.$each ?? []))

        return { matchedCount: 1, modifiedCount: 1 }
      },
    }),
  })) as unknown as typeof dbActual.db,
})
// What Nuphos wrote into a conversation.
const appended: { sessionId: string; text: string }[] = []

useAgentDb({
  conversationStoppedSince: async () => false,
  appendConversationMessages: async ({ sessionId, messages }) => {
    for (const message of messages)
      appended.push({ sessionId, text: JSON.stringify(message.parts) })
  },
  agentMessages: () => {
    const none = {
      sort: () => none,
      limit: () => none,
      toArray: async () => (newest ? [newest] : []),
    }

    return {
      findOne: async (filter: { sessionId?: string; index?: number }) =>
        filter.sessionId === 'ops' && filter.index === 0 ? newest : null,
      find: () => none,
    }
  },
  getConversationBySessionId: async (id) => ({ ...conversation, sessionId: id }),
  getConversationWithMessages: async (id) => ({
    conversation: { ...conversation, sessionId: id },
    messages: [],
  }),
})

function attach(
  reattached: boolean | Promise<boolean> | undefined,
  state = 'dormant',
  lastOutcome?: unknown,
) {
  sessionsByConversation.set('team:child', {
    openabSessionId: 'sess-1',
    ...(reattached === undefined ? {} : { reattached: Promise.resolve(reattached) }),
    client: { getSessionExecutionState: async () => ({ state, lastOutcome }) },
  } as unknown as TeamSession)
}

/** Lets the report that follows the child's run finish. */
const settle = () => Bun.sleep(10)

beforeEach(() => {
  runs.length = 0
  reopened.length = 0
  appended.length = 0
  released = 0
  chat = undefined
  newest = undefined
  finishReasons = ['connection-lost', 'stop']
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({
      mode: 'run',
      carried: [],
      release: () => {
        released += 1
      },
    }),
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'completed', finishReason: finishReasons.shift() }
    },
  })
})
afterEach(async () => {
  resetTurnRunner()
  sessionsByConversation.delete('team:child')
  await clearPendingUserMessages('owner', 'child')
  await clearPendingUserMessages('owner', 'parent')
})

test('a thread turn lost to a runtime restart tells its sender, once', async () => {
  attach(true, 'dormant')
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child', 'parent'])
  expect(runs[1]?.messages.at(-1)).toMatchObject({
    metadata: {
      source: 'agent.resource',
      resourceUrl: '/teams/team/agent/child',
      sender: { type: 'system', id: 'nuphos' },
    },
  })
  expect(JSON.stringify(runs[1]?.messages.at(-1)?.parts)).toContain('was cut off')
})

test('the notice quotes a sealed message whole, for the thread it was sealed for', async () => {
  const sealed = `e2e1.1.${'A'.repeat(300)}`

  attach(true, 'dormant')
  await (
    await startThreadTurn({ ...data, prompt: sealed })
  ).run
  await settle()

  // Part of an envelope opens nowhere, and a turn that holds one is refused.
  expect(JSON.stringify(runs[1]?.messages.at(-1)?.parts)).toContain(
    `It began: \\"sealed-for:child:${sealed}\\".`,
  )
})

test('an answer whose turn a runtime restart cut off keeps its question answered', async () => {
  attach(true, 'dormant')
  await (
    await startConversationTurn(
      {
        ...data,
        messageId: 'answer',
        answers: {
          id: 'q1',
          category: 'approval',
          question: 'Publish the draft?',
          status: 'open',
          askedAt: new Date(),
        },
      },
      { ...conversation, sessionId: 'child' },
      'Your question (requestId q1) was answered.',
      'agent.resource',
      systemSender({ kind: 'nuphos', subkind: 'decision' }, 'Nuphos'),
    )
  ).run
  await settle()

  expect(reopened).toHaveLength(0)
  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
  // Not silently gone: the conversation says its turn was cut off.
  expect(appended).toEqual([
    {
      sessionId: 'child',
      text: expect.stringContaining('The turn your answer started was cut off'),
    },
  ])
})

const question = (id: string) => ({
  id,
  category: 'approval' as const,
  question: 'Publish the draft?',
  status: 'open' as const,
  askedAt: new Date(),
})
const answer = (id: string): PendingUserMessage => ({
  id,
  renderedText: `Your question (requestId ${id}) was answered.`,
  source: 'agent.resource',
  receivedAt: new Date().toISOString(),
  metadata: systemSender({ kind: 'nuphos', subkind: 'decision' }, 'Nuphos'),
  answers: question(id),
})
const cutOffLines = () => appended.filter((entry) => entry.text.includes('was cut off'))

test('an answer and a send cut off in one turn say the cut once, under the send', async () => {
  attach(true, 'dormant')
  const send: PendingUserMessage = {
    id: 'send',
    renderedText: 'and also check the logs',
    source: 'app',
    receivedAt: new Date().toISOString(),
    chat: {
      streamId: 'stream',
      message: { id: 'send', role: 'user', parts: [{ type: 'text', text: 'and also check' }] },
      locale: 'en',
      localTools: false,
    },
  }

  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({
      mode: 'run',
      carried: [answer('q1'), send],
      release: () => {},
    }),
    runAgentForTrigger: async () => ({ status: 'completed', finishReason: 'connection-lost' }),
  })
  await (
    await startConversationTurn(
      { ...data, messageId: 'q1' },
      { ...conversation, sessionId: 'child' },
      'Your question (requestId q1) was answered.',
      'agent.resource',
      systemSender({ kind: 'nuphos', subkind: 'decision' }, 'Nuphos'),
    )
  ).run
  await settle()

  expect(reopened).toHaveLength(0)
  expect(cutOffLines()).toEqual([
    { sessionId: 'child', text: expect.stringContaining('This message was cut off') },
  ])
})

test('answers cut off with a channel wake say the cut once, and the wake goes back', async () => {
  const wake: PendingUserMessage = {
    id: 'wake',
    renderedText: 'New posts in #ops',
    source: 'agent.resource',
    receivedAt: new Date().toISOString(),
    metadata: systemSender({ kind: 'channel', channelId: 'ops' }, '#ops'),
  }
  const again = await requeuedAfter(
    { userId: 'owner', teamId: 'team', targetSessionId: 'child' },
    [answer('q1'), answer('q2'), wake],
    false,
  )

  expect(again(wake)).toBe('ops')
  expect(cutOffLines()).toEqual([
    { sessionId: 'child', text: expect.stringContaining('The turn your answer started') },
  ])
})

// #5370: a Trigger's fire has nobody to read a cut-off notice, so it was just gone.
test('a Trigger fire a runtime restart cut off goes back to the queue', async () => {
  attach(true, 'idle')
  await (
    await startConversationTurn(
      { ...data, messageId: 'fire' },
      { ...conversation, sessionId: 'child' },
      'Nightly check',
      'agent.resource',
      systemSender({ kind: 'trigger', triggerId: '0123456789abcdef01234567' }, 'Nightly check'),
    )
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
  expect((await listPendingUserMessages('owner', 'child')).map((m) => m.id)).toEqual(['fire'])
})

test('a turn a restart cut off goes back without an earlier wait on its computer', async () => {
  attach(true, 'idle')
  const fire = (id: string): PendingUserMessage => ({
    id,
    renderedText: 'Nightly check',
    source: 'agent.resource',
    receivedAt: new Date().toISOString(),
    metadata: systemSender({ kind: 'trigger', triggerId: '0123456789abcdef01234567' }, 'Nightly'),
  })

  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({
      mode: 'run',
      carried: [{ ...fire('waited'), offlineSince: new Date(Date.now() - 61_000).toISOString() }],
      release: () => {},
    }),
    runAgentForTrigger: async () => ({ status: 'completed', finishReason: 'connection-lost' }),
  })
  await (
    await startConversationTurn(
      { ...data, messageId: 'fire' },
      { ...conversation, sessionId: 'child' },
      'Nightly check',
      'agent.resource',
      systemSender({ kind: 'trigger', triggerId: '0123456789abcdef01234567' }, 'Nightly'),
    )
  ).run
  await settle()

  const [head] = await listPendingUserMessages('owner', 'child')

  expect(head?.id).toBe('waited')
  expect(head?.offlineSince).toBeUndefined()
})

// #6001: sending a fire that already ran a tool again would run that tool a second time.
test('a turn lost after a lookup wait goes back without the old start', async () => {
  const uncheckedSince = new Date(Date.now() - 61 * 60_000).toISOString()

  for (const reason of [LOST_TURN, NEVER_DELIVERED]) {
    const wake: PendingUserMessage = {
      id: 'wake',
      renderedText: 'CI passed',
      source: 'agent.resource',
      receivedAt: new Date().toISOString(),
      metadata: systemSender({ kind: 'trigger', triggerId: '0123456789abcdef01234567' }, 'CI'),
      uncheckedSince,
    }

    await settleLostTurn(data, [wake], { reason, ranTools: false })
    const [waiting] = await listPendingUserMessages('owner', data.targetSessionId)

    expect(waiting?.id).toBe('wake')
    expect(waiting?.uncheckedSince).toBeUndefined()
    await clearPendingUserMessages('owner', data.targetSessionId)
  }
})

test('a Trigger fire that ran a tool before the restart is not queued again', async () => {
  attach(true, 'idle')
  finishReasons = ['connection-lost-after-tools']
  await (
    await startConversationTurn(
      { ...data, messageId: 'fire' },
      { ...conversation, sessionId: 'child' },
      'Nightly check',
      'agent.resource',
      systemSender({ kind: 'trigger', triggerId: '0123456789abcdef01234567' }, 'Nightly check'),
    )
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
  expect(await listPendingUserMessages('owner', 'child')).toEqual([])
})

// A child Task whose runtime never got back on stopped, and its parent never heard.
test('a thread turn whose runtime could not be reached again tells its sender, once', async () => {
  attach(Promise.reject(new Error('Failed to connect')))
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child', 'parent'])
  expect(JSON.stringify(runs[1]?.messages.at(-1)?.parts)).toContain('was cut off')
})

test('a reattach another holder took over reports nothing', async () => {
  attach(false)
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
})

test('a lost notice is not reported back', async () => {
  attach(true, 'dormant')
  await (
    await startConversationTurn(
      { ...data, messageId: 'notice' },
      { ...conversation, sessionId: 'child' },
      'Your message to thread other was cut off.',
      'agent.resource',
      systemSender({ kind: 'nuphos' }, 'Nuphos'),
    )
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
})

const ended = [
  ['finished', { result: { stopReason: 'end_turn' } }, FINISHED_UNSEEN],
  ['failed', { error: { code: -32603, message: 'boom' } }, FAILED_UNSEEN],
] as const

for (const [how, outcome, reason] of ended) {
  test(`a thread turn that ${how} while disconnected tells its sender and does not run again`, async () => {
    attach(true, 'idle', outcome)
    await (
      await startThreadTurn(data)
    ).run
    await settle()

    expect(runs.map((run) => run.sessionId)).toEqual(['child', 'parent'])
    expect(JSON.stringify(runs[1]?.messages.at(-1))).toContain(reason)
  })

  test(`a person's turn that ${how} while disconnected is said in the conversation`, async () => {
    attach(true, 'idle', outcome)
    await noteLostTurn({ userId: 'owner', teamId: 'team', targetSessionId: 'child' })

    expect(appended).toEqual([
      { sessionId: 'child', text: expect.stringContaining(`This message ${reason}`) },
    ])
  })
}

const posted = (type: 'user' | 'agent') => ({
  index: 0,
  parts: [{ type: 'text', text: 'is it done?' }],
  metadata: {
    version: 1,
    source: 'nuphos',
    sentAt: new Date().toISOString(),
    sender: { type, id: type === 'user' ? 'person' : 'child', displayName: 'Ada' },
    requestId: 'post',
  },
})

for (const [sender, turns] of [
  ['user', 2],
  ['agent', 1],
] as const) {
  test(`a wake that finished while disconnected, the newest post by ${sender}, runs ${turns} turn(s)`, async () => {
    attach(true, 'idle', { result: { stopReason: 'end_turn' } })
    chat = { kind: 'channel', teamId: 'team', userId: 'owner', messageCount: 1 }
    newest = posted(sender)
    // The reminder turn's own end reports nothing, so it is not reminded again here.
    finishReasons = ['connection-lost']
    await (
      await startConversationTurn(
        { ...data, messageId: 'wake' },
        { ...conversation, sessionId: 'child' },
        'New posts in #ops',
        'agent.resource',
        systemSender({ kind: 'channel', channelId: 'ops' }, '#ops'),
      )
    ).run
    await settle()

    expect(runs).toHaveLength(turns)
    if (turns === 2)
      expect(JSON.stringify(runs[1]?.messages.at(-1)?.parts)).toContain('is it done?')
  })
}

test('a turn someone stopped while disconnected reports nothing', async () => {
  attach(true, 'idle', { result: { stopReason: 'cancelled' } })
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
})

test('a runtime still running the turn reports nothing', async () => {
  attach(true, 'active')
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
})

test('a turn that finished normally reports nothing', async () => {
  attach(true, 'dormant')
  finishReasons = ['stop']
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
})

test('no reattach in progress means nothing to report', async () => {
  attach(undefined)
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
})

test('a computer that never comes back does not hold the session', async () => {
  attach(new Promise<boolean>(() => {}))
  await (
    await startThreadTurn(data)
  ).run

  expect(released).toBe(1)
})

test('a thread turn the agent never received goes back to the queue, with nothing said', async () => {
  let reclaims = 0
  let puts = 0

  sessionsByConversation.set('team:child', {
    openabSessionId: 'sess-1',
    reattached: Promise.resolve(true),
    client: {
      // The runtime gives a prompt up once.
      reclaimPrompt: async () => ++reclaims === 1,
      getSessionExecutionState: async () => ({ state: 'dormant' }),
    },
  } as unknown as TeamSession)
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      runs.push(args)
      args.onPromptLost?.({
        id: 'prompt-1',
        sentAt: new Date(),
        putBack: async () => {
          puts += 1

          return false
        },
      })

      return { status: 'completed', finishReason: 'connection-lost' }
    },
  })
  await (
    await startThreadTurn(data)
  ).run
  await settle()

  expect(puts).toBe(1)
  expect((await listPendingUserMessages('owner', 'child')).map((m) => m.id)).toEqual(['delivery'])
  // Its sender hears nothing: it has not failed, and no second run has started yet.
  expect(runs.map((run) => run.sessionId)).toEqual(['child'])
  expect(cutOffLines()).toEqual([])
})
