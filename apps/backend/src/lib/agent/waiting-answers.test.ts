import { beforeEach, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { systemSender } from './message-metadata'
import { buildPendingUserMessage } from './pending-messages'
import { agentRuns } from './run-admission'
import { deliverWaitingAnswers, forgetDeliveriesInFlight } from './deliver-waiting-answers'
import { keepWaitingAnswer, waitingNote } from './waiting-answers'

import type { AgentConversation } from './db'
import type { InputRequest } from './db/pending-decision'

let memory = portabilityDb()
const turns: { text: string; answers?: string }[] = []
// 'stopped': the backend stops while the turn is starting; 'rejects': the turn is refused.
let turnMode: 'runs' | 'stopped' | 'rejects' | 'run-fails' = 'runs'

useDb({ db: () => memory })
useAgentDb({
  getConversationBySessionId: async (sessionId: string) =>
    (memory.rows('agent_conversations') as AgentConversation[]).find(
      (row) => row.sessionId === sessionId,
    ) ?? null,
})
useConversationTurn({
  startConversationTurn: async (data, _target, text) => {
    turns.push({ text, answers: data.answers?.id })
    if (turnMode === 'stopped') return new Promise(() => {})
    if (turnMode === 'rejects') throw new Error('refused')
    if (turnMode === 'run-fails')
      return { status: 'started', run: Promise.reject(new Error('Thread run failed')) }

    return { status: 'started', run: Promise.resolve(undefined) }
  },
})

const question = (id: string): InputRequest => ({
  id,
  category: 'preference',
  question: 'Which regions?',
  status: 'open',
  askedAt: new Date(),
})
const answer = (id: string) => ({
  ...buildPendingUserMessage({
    renderedText: `Your question (requestId ${id}) was answered from the Inbox.`,
    source: 'agent.resource',
    actorUserId: 'owner',
    metadata: systemSender('nuphos:decision', 'Nuphos'),
  }),
  answers: question(id),
})
const flush = () => new Promise((resolve) => setTimeout(resolve, 10))
const stored = () => memory.rows('agent_conversations')[0] as AgentConversation

beforeEach(() => {
  memory = portabilityDb()
  memory.rows('agent_conversations').push({
    sessionId: 's',
    userId: 'owner',
    teamId: 'team',
    runtimeId: 'r',
  } as AgentConversation)
  turns.length = 0
  turnMode = 'runs'
  forgetDeliveriesInFlight()
})

test('an answer its agent cannot run yet is kept, once per question, with why', async () => {
  await keepWaitingAnswer('s', answer('q1'), 'usage_limit', '2026-11-16T11:20:00.000Z')
  await keepWaitingAnswer('s', answer('q1'), 'usage_limit')

  expect(stored().waitingAnswers).toMatchObject([
    { requestId: 'q1', cause: 'usage_limit', resetsAt: '2026-11-16T11:20:00.000Z' },
  ])
  // Still answered: nothing puts it back on the open list.
  expect(stored().inputRequests).toBeUndefined()
})

test('a waiting answer reaches its agent exactly once, however many triggers fire', async () => {
  await keepWaitingAnswer('s', answer('q1'), 'offline')
  await keepWaitingAnswer('s', answer('q2'), 'auth')
  await Promise.all([deliverWaitingAnswers('s'), deliverWaitingAnswers('s')])
  await deliverWaitingAnswers('s')
  await flush()

  expect(turns).toEqual([
    { text: 'Your question (requestId q1) was answered from the Inbox.', answers: 'q1' },
    { text: 'Your question (requestId q2) was answered from the Inbox.', answers: 'q2' },
  ])
  expect(stored().waitingAnswers).toEqual([])
})

test('the card says what the answer waits for, in plain words', () => {
  expect(
    waitingNote({ cause: 'usage_limit', resetsAt: '2026-11-16T11:20:00.000Z' }, 'Claude Code'),
  ).toBe('Answered · waiting for Claude Code (out of usage until 11:20 UTC)')
  expect(waitingNote({ cause: 'auth' }, 'Codex')).toBe('Answered · waiting for Codex (signed out)')
  expect(waitingNote({ cause: 'offline' }, 'Mac mini')).toBe(
    'Answered · waiting for Mac mini (offline)',
  )
})

test('an answer survives the backend stopping mid-delivery, and is delivered after the lease', async () => {
  await keepWaitingAnswer('s', answer('q1'), 'offline')
  turnMode = 'stopped'
  void deliverWaitingAnswers('s')
  await new Promise((resolve) => setTimeout(resolve, 10))
  // "Restart": the answer is still waiting, claimed by the delivery that never finished.
  forgetDeliveriesInFlight()
  turnMode = 'runs'
  await deliverWaitingAnswers('s')
  expect(turns).toHaveLength(1)
  expect(stored().waitingAnswers).toHaveLength(1)

  stored().waitingAnswers![0]!.deliveringAt = new Date(Date.now() - 10 * 60_000)
  await deliverWaitingAnswers('s')
  await flush()
  expect(turns).toHaveLength(2)
  expect(stored().waitingAnswers).toEqual([])
})

test('a refused delivery releases the claim, so the next trigger retries at once', async () => {
  await keepWaitingAnswer('s', answer('q1'), 'offline')
  turnMode = 'rejects'
  await deliverWaitingAnswers('s')
  expect(stored().waitingAnswers).toMatchObject([{ requestId: 'q1' }])
  expect(stored().waitingAnswers![0]!.deliveringAt).toBeUndefined()

  turnMode = 'runs'
  await deliverWaitingAnswers('s')
  await flush()
  expect(stored().waitingAnswers).toEqual([])
})

test('a turn that fails before the delivery finishes releases the entry instead of dropping it', async () => {
  await keepWaitingAnswer('s', answer('q1'), 'offline')
  turnMode = 'stopped'
  void deliverWaitingAnswers('s')
  await new Promise((resolve) => setTimeout(resolve, 10))
  await keepWaitingAnswer('s', answer('q1'), 'auth')

  expect(stored().waitingAnswers).toMatchObject([{ requestId: 'q1', cause: 'auth' }])
  expect(stored().waitingAnswers![0]!.deliveringAt).toBeUndefined()
})

test('a lapsed claim is left alone while a turn of the agent runs, and pulled when a run fails undelivered', async () => {
  await keepWaitingAnswer('s', answer('q1'), 'offline')
  turnMode = 'stopped'
  void deliverWaitingAnswers('s')
  await flush()
  forgetDeliveriesInFlight()
  stored().waitingAnswers![0]!.deliveringAt = new Date(Date.now() - 10 * 60_000)
  turnMode = 'runs'

  agentRuns.set('live', {
    key: 'live',
    streamId: 'live',
    sessionId: 's',
    userId: 'owner',
    createdAt: 1,
    done: false,
  } as never)
  await deliverWaitingAnswers('s')
  expect(turns).toHaveLength(1)
  agentRuns.delete('live')

  // A turn that failed for a reason that does not keep the answer waiting leaves nothing to retry.
  turnMode = 'run-fails'
  await deliverWaitingAnswers('s')
  await flush()
  expect(turns).toHaveLength(2)
  expect(stored().waitingAnswers).toEqual([])
})
