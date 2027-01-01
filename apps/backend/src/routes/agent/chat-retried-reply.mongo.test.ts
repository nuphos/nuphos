// A client whose turn failed before the agent ran it sends the same request again, on the
// same stream. Against a real MongoDB: the retry's reply must take the failed one's place.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { setupAgentIndexes } from '@/lib/agent/db/events'
import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { appendTranscriptMessages } from '@/lib/agent/db/transcript'
import { closeDb, connectDb } from '@/lib/db'
import { AppError } from '@/lib/errors'

import { finishPreviewTurn, persistInterruptedPreviewTurn } from './chat-preview-finish'
import { buildSlackBoundTurnPlan } from './chat-slack-bound'

import type { AgentRun } from './types'
import type { UIMessage } from 'ai'

const SESSION = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const TEAM = new ObjectId().toHexString()
const STREAM = 'stream-retried'

const prompt: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }

const run = { streamId: STREAM, abortController: new AbortController(), trace: {} } as AgentRun

const plan = () =>
  buildSlackBoundTurnPlan({
    body: { id: SESSION, messages: [prompt], streamId: STREAM },
    clientView: [prompt],
    serverHistoryOnly: true,
    sessionId: SESSION,
    runOwnerUserId: OWNER,
    teamId: TEAM,
  })

const turn = (messages: UIMessage[]) => ({
  run,
  sessionId: SESSION,
  teamId: TEAM,
  userId: OWNER,
  messages,
  firstMessage: 'hello',
  locale: 'en',
  provider: 'claude-code',
  reasoning: '',
  toolSteps: [],
  finalStepStart: 0,
  steered: [],
  emit: () => null,
})

const offline = (messages: UIMessage[]) =>
  persistInterruptedPreviewTurn({
    ...turn(messages),
    text: '',
    error: new AppError(409, 'runtime_offline', 'The computer running this agent is offline.'),
  })

const transcript = async () =>
  (await agentMessages().find({ sessionId: SESSION }).sort({ index: 1 }).toArray()).map(
    (message) => [message.messageId, (message.parts as { type: string }[]).map((p) => p.type)],
  )

describe.skipIf(!process.env.TEST_MONGODB_URI)('a turn retried on the same stream', () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
    await agentConversations().insertOne({
      sessionId: SESSION,
      userId: OWNER,
      teamId: TEAM,
      title: 'hello',
      firstMessage: 'hello',
      locale: 'en',
      messageCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never)
  })

  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: SESSION })
    await agentConversations().deleteMany({ sessionId: SESSION })
    await closeDb()
  })

  test('stores the reply of the retry in place of the failed one', async () => {
    await appendTranscriptMessages({
      sessionId: SESSION,
      userId: OWNER,
      teamId: TEAM,
      title: '',
      firstMessage: 'hello',
      messages: [prompt] as never,
      preserveTitle: true,
    })
    await offline([prompt])
    expect(await transcript()).toEqual([
      ['u1', ['text']],
      [STREAM, ['turn-interrupted']],
    ])

    const { messages } = await plan()

    await finishPreviewTurn({
      ...turn(messages),
      requestId: 'retry',
      text: 'answered',
      memory: null,
    })

    expect(await transcript()).toEqual([
      ['u1', ['text']],
      [STREAM, ['text']],
    ])
    expect((await agentConversations().findOne({ sessionId: SESSION }))?.messageCount).toBe(2)
    // The failed attempt is not history for the agent.
    expect(messages.map((message) => message.id)).toEqual(['u1'])
  })

  test('keeps a failed reply that ran a tool', async () => {
    await agentMessages().deleteMany({ sessionId: SESSION })
    await persistInterruptedPreviewTurn({
      ...turn([prompt]),
      text: '',
      toolSteps: [{ toolCallId: 'call-1', toolName: 'Bash', input: {}, output: 'done' }],
      error: new AppError(409, 'runtime_offline', 'The computer running this agent is offline.'),
    })

    await plan()

    expect(await transcript()).toContainEqual([STREAM, ['tool', 'turn-interrupted']])
  })
})
