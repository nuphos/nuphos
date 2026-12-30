import { beforeEach, expect, test } from 'bun:test'

import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import { useAgentDb } from '@/lib/test/doubles/agent-db'

import { FAILED_UNSEEN, FINISHED_UNSEEN, NEVER_DELIVERED } from './lost-turn'
import { noteLostTurn, settleLostTurn } from './undelivered-send'

import type { PendingUserMessage } from './pending-messages'

import type { appendConversationMessages } from './db'
import type { TeamSession } from '@/lib/claude-code-preview/team-openab-runtime'

// Run with: cd apps/backend && bun test src/lib/agent/lost-turn-notice.test.ts

let appended: Parameters<typeof appendConversationMessages>[0][] = []

useAgentDb({
  conversationStoppedSince: async () => false,
  appendConversationMessages: async (data) => {
    appended.push(data)
  },
})

const target = { userId: 'owner', teamId: 'team', targetSessionId: 'task' }

/** `lastOutcome` is how the turn ended, as the runtime that ran it recorded; a restarted one has none. */
function attach(state: string, reattached = true, lastOutcome?: unknown) {
  sessionsByConversation.set('team:task', {
    openabSessionId: 'sess-1',
    reattached: Promise.resolve(reattached),
    client: { getSessionExecutionState: async () => ({ state, lastOutcome }) },
  } as unknown as TeamSession)
}

/** A session whose runtime reports each snapshot in turn, then keeps the last one. */
function attachSnapshot(...snapshots: Record<string, unknown>[]) {
  sessionsByConversation.set('team:task', {
    openabSessionId: 'sess-1',
    reattached: Promise.resolve(true),
    client: {
      getSessionExecutionState: async () =>
        snapshots.length > 1 ? snapshots.shift() : snapshots[0],
    },
  } as unknown as TeamSession)
}

beforeEach(() => {
  appended = []
  sessionsByConversation.delete('team:task')
})

test('a turn its computer restarted under (an update) says it was cut off', async () => {
  // A restarted runtime comes back with its agent loaded (idle) or not yet (dormant).
  for (const state of ['dormant', 'interrupted', 'idle']) {
    appended = []
    attach(state)
    await noteLostTurn(target)
    expect(appended).toHaveLength(1)
    expect(appended[0]?.sessionId).toBe('task')
    expect(appended[0]?.messages[0]?.parts).toEqual([
      { type: 'text', text: expect.stringMatching(/^This message was cut off/) },
    ])
  }
})

// As the runtime reports it while a model settings read brings the agent back.
const restoring = {
  state: 'active',
  phase: 'configuring',
  providerState: 'unknown',
  operation: 'loading',
  requestPending: true,
  lastOutcome: null,
}

test('a restarted runtime still restoring the session says the turn was cut off', async () => {
  attachSnapshot(restoring, { state: 'idle', phase: 'idle' })
  await noteLostTurn(target)
  expect(appended).toHaveLength(1)
})

test('a turn still running once the restore ends says nothing', async () => {
  // A prompt cold-loading its session looks the same while a settings read restores it.
  attachSnapshot(restoring, { state: 'active', phase: 'starting' })
  await noteLostTurn(target)
  expect(appended).toEqual([])
})

test('a turn that finished while the connection was down says its reply may be missing', async () => {
  for (const state of ['idle', 'dormant']) {
    appended = []
    attach(state, true, { result: { stopReason: 'end_turn' } })
    await noteLostTurn(target)
    expect(appended[0]?.messages[0]?.parts).toEqual([
      { type: 'text', text: `This message ${FINISHED_UNSEEN}` },
    ])
  }
})

test('a Trigger fire that ended unseen is said in the conversation', async () => {
  const fire = {
    source: 'agent.resource',
    metadata: { sender: { id: 'trigger:0123456789abcdef01234567' } },
  } as PendingUserMessage
  const settle = (reason: string) => settleLostTurn(target, [fire], { reason, ranTools: false })

  // A finished fire is said but not reported undelivered, so its Trigger records no failure.
  expect(await settle(FINISHED_UNSEEN)).toEqual([])
  expect(await settle(FAILED_UNSEEN)).toEqual([fire])
  expect(appended.map((entry) => entry.messages[0]?.parts)).toEqual(
    [FINISHED_UNSEEN, FAILED_UNSEEN].map((reason) => [
      { type: 'text', text: `The turn a Trigger started ${reason}` },
    ]),
  )
})

test('a turn the runtime kept running or someone stopped, or a session that did not come back, says nothing', async () => {
  attach('active')
  await noteLostTurn(target)
  attach('idle', true, { result: { stopReason: 'cancelled' } })
  await noteLostTurn(target)
  attach('dormant', false)
  await noteLostTurn(target)
  sessionsByConversation.delete('team:task')
  await noteLostTurn(target)
  expect(appended).toEqual([])
})

/** A restarted runtime, giving a prompt back or not; `puts` counts how often it waits again. */
async function lose(reclaim: () => Promise<boolean>, putBackCovers = true) {
  const asked: string[] = []
  let puts = 0

  sessionsByConversation.set('team:task', {
    openabSessionId: 'sess-1',
    reattached: Promise.resolve(true),
    client: {
      reclaimPrompt: async (_session: string, id: string) => {
        asked.push(id)

        return reclaim()
      },
      getSessionExecutionState: async () => ({ state: 'dormant' }),
    },
  } as unknown as TeamSession)
  await noteLostTurn({
    ...target,
    lost: {
      id: 'prompt-1',
      sentAt: new Date(),
      putBack: async () => {
        puts += 1

        return putBackCovers
      },
    },
  })

  return { asked, puts, said: appended.map((entry) => entry.messages[0]?.parts) }
}

test('a send the agent never received waits again, with nothing said', async () => {
  expect(await lose(async () => true)).toEqual({ asked: ['prompt-1'], puts: 1, said: [] })
})

test('a send that never ran and cannot wait again says it was not sent', async () => {
  expect((await lose(async () => true, false)).said).toEqual([
    [{ type: 'text', text: `This message ${NEVER_DELIVERED}` }],
  ])
})

test('a prompt the runtime may have delivered is not sent again', async () => {
  // It reached the agent, or an older runtime does not know the request.
  for (const reclaim of [
    async () => false,
    async (): Promise<boolean> => {
      throw new Error('Method not found')
    },
  ]) {
    appended = []
    const { puts, said } = await lose(reclaim)

    expect(puts).toBe(0)
    expect(said).toEqual([
      [{ type: 'text', text: expect.stringMatching(/^This message was cut off/) }],
    ])
  }
})
