import '@/routes/agent'

import { expect, spyOn, test } from 'bun:test'

import * as runStore from '@/lib/agent/run-store'
import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import * as decisions from '@/lib/claude-code-preview/decision-waiter'
import { OpenAbConnectError } from '@/lib/claude-code-preview/openab-acp-connect'
import * as runtime from '@/lib/claude-code-preview/session-execution-state'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRedis } from '@/lib/test/doubles/redis'

import type { LostPrompt } from '@/lib/agent/lost-turn'
import type { TeamSession } from '@/lib/claude-code-preview/team-openab-runtime'

useRedis({ redisEnabled: () => false, withRedis: async () => null })
let stoppedAt: Date | undefined
const said: unknown[] = []

const stubDb = useAgentDb({
  unstoreRequeuedMessages: async () => {},
  appendConversationMessages: async (data) => {
    said.push(data)
  },
  markConversationStopped: async () => {
    stoppedAt = new Date()
  },
  conversationStoppedSince: async (_sessionId, since) => Boolean(stoppedAt && stoppedAt >= since),
})

const { buildPendingUserMessage, enqueuePendingUserMessage } =
  await import('@/lib/agent/pending-messages')
const { listPendingUserMessages } = await import('@/lib/agent/pending-queue')
const { previewHandOff } = await import('./chat-preview-lost')
const { stopConversationTurn } = await import('./run-cancel')
const { noteLostTurn } = await import('@/lib/agent/undelivered-send')

/** A turn whose connection dropped: what is queued at each step. */
async function drop(sessionId: string, from: 'queue' | 'taken-back' | 'direct') {
  const queued = buildPendingUserMessage({
    renderedText: 'Run the tests',
    source: 'app',
    actorUserId: 'u1',
  })
  const waiting = async () => (await listPendingUserMessages('u1', sessionId)).map((m) => m.id)
  const steps: string[] = []
  let lost: LostPrompt | undefined

  if (from === 'queue') await enqueuePendingUserMessage('u1', sessionId, queued)
  const handOff = previewHandOff(
    {
      userId: 'u1',
      sessionId,
      queued,
      direct: from === 'direct',
      endpoint: {},
      onPromptLost: (prompt: LostPrompt) => {
        steps.push('told')
        lost = prompt
      },
    } as never,
    { current: () => ({ abortController: new AbortController() }) } as never,
  )

  await handOff.lost([], async () => steps.push('recorded'))
  const meanwhile = await waiting()
  const settled = await lost?.putBack()

  expect(steps).toEqual(['recorded', 'told'])
  expect(lost?.id).toBe(handOff.promptId)

  return { meanwhile, settled, after: await waiting(), id: queued.id }
}

test('a send waits only once it is known that the agent never had it, and only once', async () => {
  for (const from of ['queue', 'direct'] as const) {
    const { meanwhile, settled, after, id } = await drop(`conv-lost-${from}`, from)

    // Nothing left to run while the runtime may still have the prompt.
    expect(meanwhile).toEqual([])
    expect(settled).toBe(true)
    expect(after).toEqual([id])
  }
})

test('a send its sender took back stays gone', async () => {
  const { settled, after } = await drop('conv-lost-withdrawn', 'taken-back')

  expect(settled).toBe(true)
  expect(after).toEqual([])
})

/** Loses a send, presses Stop before or during the outage, then has the runtime give it back. */
async function stopped(sessionId: string, when: 'before the send' | 'while away') {
  const queued = buildPendingUserMessage({
    renderedText: 'Run the tests',
    source: 'app',
    actorUserId: 'u1',
  })
  const spies = [
    spyOn(runtime, 'cancelConversationRuntime').mockRejectedValue(
      new OpenAbConnectError('OpenAB ACP connection timed out'),
    ),
    spyOn(runStore, 'getActiveAgentRunForSession').mockResolvedValue(null as never),
    spyOn(decisions, 'abandonPendingPreviewWaits').mockResolvedValue(0),
  ]
  const stop = async () => {
    const conversation = { userId: 'u1', teamId: 'team', sessionId }

    expect(await stopConversationTurn(conversation as never)).toBe('runtime_unreachable')
  }
  let lost: LostPrompt | undefined

  try {
    stoppedAt = undefined
    if (when === 'before the send') {
      await stop()
      await Bun.sleep(2)
    }
    const handOff = previewHandOff(
      {
        userId: 'u1',
        sessionId,
        queued,
        direct: true,
        endpoint: {},
        onPromptLost: (prompt: LostPrompt) => {
          lost = prompt
        },
      } as never,
      { current: () => ({ abortController: new AbortController() }) } as never,
    )

    await handOff.lost([], async () => {})
    if (when === 'while away') await stop()
    sessionsByConversation.set(`team:${sessionId}`, {
      openabSessionId: 'sess-1',
      reattached: Promise.resolve(true),
      client: { reclaimPrompt: async () => true },
    } as unknown as TeamSession)
    await noteLostTurn({ userId: 'u1', teamId: 'team', targetSessionId: sessionId, lost })
  } finally {
    for (const spy of spies) spy.mockRestore()
    sessionsByConversation.delete(`team:${sessionId}`)
  }
  const waiting = await listPendingUserMessages('u1', sessionId)

  return { waiting: waiting.map((m) => m.id), id: queued.id }
}

test('a send stopped while its computer was away does not run when the computer is back', async () => {
  expect((await stopped('conv-lost-stopped', 'while away')).waiting).toEqual([])
  expect(said).toEqual([])
})

test('an earlier Stop does not hold back a later send', async () => {
  const { waiting, id } = await stopped('conv-lost-stopped-earlier', 'before the send')

  expect(waiting).toEqual([id])
})

test('a send whose Stop record cannot be read is said as cut off, not sent', async () => {
  stubDb({
    conversationStoppedSince: async () => {
      throw new Error('read failed')
    },
  })

  expect((await stopped('conv-lost-unread', 'before the send')).waiting).toEqual([])
  expect(JSON.stringify(said)).toContain('This message was cut off')
})
