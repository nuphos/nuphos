import { afterEach, beforeEach, expect, test } from 'bun:test'

import { config } from '@/config'
import { refusal } from '@/lib/claude-code-preview/runtime-refusal'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useObservability } from '@/lib/test/doubles/observability'
import { useRedis } from '@/lib/test/doubles/redis'

import { executeConversationTurn } from './conversation-turn'
import { startQueuedTurn } from './queued-turn'
import {
  buildPendingUserMessage,
  clearPendingUserMessages,
  enqueuePendingUserMessage,
  hasPendingUserMessage,
  hasPendingUserMessages,
} from './pending-messages'
import { startThreadTurn } from './thread-bridge'
import { installTurnRunner, resetTurnRunner } from './turn-runner'

import type { AgentConversation, AgentCredentialAccess } from './db'
import type { ThreadTurn } from './thread-bridge'
import type { TurnRunner } from './turn-runner'

const data: ThreadTurn = {
  userId: 'owner',
  teamId: 'team',
  sessionId: 'source',
  targetSessionId: 'target',
  messageId: 'delivery',
  prompt: 'CI passed',
  locale: 'en',
}
const source = {
  sessionId: 'source',
  userId: 'owner',
  teamId: 'team',
  title: 'Original',
  firstMessage: 'Original task',
  credentialAccess: { awsRoleIds: [] } as unknown as AgentCredentialAccess,
  agentRuntime: 'codex',
  runtimeId: 'runtime',
} as AgentConversation
const acceptedIds = new Set<string>()
let alreadyAccepted = false
const historyReads: (number | undefined)[] = []
let released = 0
const runs: Parameters<TurnRunner['runAgentForTrigger']>[0][] = []
const claims: Parameters<TurnRunner['claimAgentRunOrEnqueue']>[0][] = []
const logged: { event: string; properties?: Record<string, unknown> }[] = []

useConversationChatRoute({
  resolveConversationChatRuntime: async () => ({ runtime: 'claude-code' }),
})
useObservability({
  logEvent: (_level, event, properties) => {
    logged.push({ event, properties })
  },
})
const redisDouble = useRedis({})

useIdentity({
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
const accepted = (messageId: string) => alreadyAccepted || acceptedIds.has(messageId)

useAgentDb({
  agentMessages: () => ({
    findOne: async ({ messageId }: { messageId: string }) =>
      accepted(messageId) ? { _id: 'accepted' } : null,
    find: ({ messageId }: { messageId: { $in: string[] } }) => ({
      toArray: async () => messageId.$in.filter(accepted).map((id) => ({ messageId: id })),
    }),
  }),
  getConversationBySessionId: async (id) => ({ ...source, sessionId: id }),
  getConversationWithMessages: async (_session, _viewer, _team, options) => {
    historyReads.push(options?.tail)

    return historyDouble()
  },
})
const historyDouble = () => ({
  conversation: { ...source, sessionId: 'target' },
  messages: [
    {
      messageId: alreadyAccepted ? 'delivery' : 'prior',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Earlier result' }],
    },
  ],
})

beforeEach(() => {
  alreadyAccepted = false
  acceptedIds.clear()
  historyReads.length = 0
  released = 0
  runs.length = 0
  claims.length = 0
  logged.length = 0
  installTurnRunner({
    claimAgentRunOrEnqueue: async (args) => {
      claims.push(args)

      return {
        mode: 'run',
        carried: [],
        release: () => {
          released++
        },
      }
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'completed' }
    },
  })
})
afterEach(async () => {
  resetTurnRunner()
  await clearPendingUserMessages('owner', 'target')
})

test('idle target wakes through the normal runner and keeps transcript, actor and approvals', async () => {
  const { status, run } = await startThreadTurn(data)

  expect(status).toBe('started')
  await run
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({
    userId: 'owner',
    teamId: 'team',
    sessionId: 'target',
    origin: 'user',
  })
  expect(runs[0]?.messages).toHaveLength(2)
  expect(runs[0]?.messages[0]?.id).toBe('prior')
  expect(runs[0]?.messages[1]).toMatchObject({
    metadata: {
      sender: { type: 'agent', id: 'source' },
      source: 'agent.thread',
      sourceSessionId: 'source',
    },
    parts: [{ type: 'text', text: 'CI passed' }],
  })
  expect(runs[0]?.messages[1]?.metadata).toEqual(claims[0]?.message.metadata)
  expect(claims[0]?.message.id).toBe('delivery')
  expect(released).toBe(1)
})

test('a turn logs how much history it read, so a retry that rereads it shows', async () => {
  await (
    await startThreadTurn(data)
  ).run
  expect(
    logged.find((entry) => entry.event === 'agent.turn.history_loaded')?.properties,
  ).toMatchObject({
    session_id: 'target',
    message_count: 1,
    attempts: 0,
  })
})

test('a turn reads a bounded tail of its history, never the whole transcript', async () => {
  await (
    await startThreadTurn(data)
  ).run
  expect(runs).toHaveLength(1)
  expect(historyReads).toHaveLength(1)
  // A long session holds tens of thousands of messages.
  expect(historyReads[0]).toBeWithin(1, 501)
})

test('busy target queues without blocking the sending thread or starting a second run', async () => {
  installTurnRunner({
    claimAgentRunOrEnqueue: async (args) => {
      claims.push(args)

      return { mode: 'queued' }
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'completed' }
    },
  })
  expect((await startThreadTurn(data)).status).toBe('queued')
  expect(claims[0]?.message.renderedText).toBe('CI passed')
  expect(claims[0]?.message.metadata?.sourceSessionId).toBe('source')
  expect(runs).toHaveLength(0)
})

test('a message queued behind a turn runs once the session is released', async () => {
  const slack = buildPendingUserMessage({ renderedText: 'from Slack', source: 'slack' })
  const thread = buildPendingUserMessage({
    renderedText: 'CI passed',
    source: 'agent.thread',
    actorUserId: 'owner',
  })

  installTurnRunner({
    claimAgentRunForSession: async () => () => {
      released++
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'completed' }
    },
  })
  await enqueuePendingUserMessage('owner', 'target', slack)
  await enqueuePendingUserMessage('owner', 'target', thread)
  await startQueuedTurn('owner', 'target')

  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({ userId: 'owner', sessionId: 'target', source: 'agent.thread' })
  expect(runs[0]?.messages.map((message) => message.id)).toEqual(['prior', thread.id])
  expect(released).toBe(1)
  // Slack answers in its channel, so its own handler adopts that message.
  expect(await hasPendingUserMessage('owner', 'target', slack.id)).toBe(true)
})

test('a session still held elsewhere leaves its queue to the holder', async () => {
  installTurnRunner({ claimAgentRunForSession: async () => null })
  await enqueuePendingUserMessage(
    'owner',
    'target',
    buildPendingUserMessage({ renderedText: 'CI passed', source: 'agent.thread' }),
  )
  await startQueuedTurn('owner', 'target')

  expect(runs).toHaveLength(0)
  expect(await hasPendingUserMessages('owner', 'target')).toBe(true)
})

test('recovered pending messages include the delivery exactly once', async () => {
  installTurnRunner({
    claimAgentRunOrEnqueue: async (args) => ({
      mode: 'run',
      carried: [args.message],
      release: () => {
        released++
      },
    }),
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'completed' }
    },
  })
  await (
    await startThreadTurn(data)
  ).run
  expect(JSON.stringify(runs[0]?.messages).match(/CI passed/g)).toHaveLength(1)
  expect(runs[0]?.messages[1]?.metadata).toMatchObject({
    source: 'agent.thread',
    sourceSessionId: 'source',
  })
})

test('redelivery of an already accepted message does not repeat work', async () => {
  alreadyAccepted = true
  await (
    await startThreadTurn(data)
  ).run
  expect(runs).toHaveLength(0)
  expect(claims).toHaveLength(0)
})

test('redelivery already queued on a busy target does not enqueue twice', async () => {
  await enqueuePendingUserMessage('owner', 'target', {
    ...buildPendingUserMessage({ renderedText: 'CI passed', source: 'agent.thread' }),
    id: data.messageId,
  })
  await (
    await startThreadTurn(data)
  ).run
  expect(claims).toHaveLength(0)
  expect(runs).toHaveLength(0)
})

test('runner failure releases the claim, fails the durable job and tells the sender', async () => {
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({
      mode: 'run',
      carried: [],
      release: () => {
        released++
      },
    }),
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'failed' }
    },
  })
  await expect(startThreadTurn(data).then(({ run }) => run)).rejects.toThrow('Thread run failed')
  await Bun.sleep(10)
  // The target's turn, then the notice's own turn in the sender, which is not reported again.
  expect(runs.map((run) => run.sessionId)).toEqual(['target', 'source'])
  expect(released).toBe(2)
})

test('a refused turn whose messages cannot be queued again tells the sender', async () => {
  const { enabled } = config.redis

  redisDouble({ redisEnabled: () => true, withRedis: async () => null })
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (args.sessionId === 'target') throw refusal('busy')

      return { status: 'completed' }
    },
  })
  config.redis.enabled = true
  try {
    await expect(startThreadTurn(data).then(({ run }) => run)).rejects.toThrow('could not be kept')
    await Bun.sleep(10)
  } finally {
    config.redis.enabled = enabled
  }
  expect(runs.map((run) => run.sessionId)).toEqual(['target', 'source'])
})

test('full pending queue is an error, not a delivery receipt', async () => {
  installTurnRunner({ claimAgentRunOrEnqueue: async () => ({ mode: 'dropped' }) })
  await expect(startThreadTurn(data).then(({ run }) => run)).rejects.toThrow('could not be queued')
})

test('recovered batch preserves every delivery ID and metadata across redelivery', async () => {
  const earlier = {
    ...buildPendingUserMessage({
      renderedText: 'Earlier delegated task',
      source: 'agent.thread',
      actorUserId: 'owner',
      metadata: {
        version: 1,
        sender: { type: 'user', id: 'owner', displayName: 'Owner' },
        source: 'nuphos',
        sentAt: '2026-10-06T00:00:00Z',
      },
    }),
    id: 'earlier-delivery',
  }

  installTurnRunner({
    claimAgentRunOrEnqueue: async (args) => {
      claims.push(args)

      return {
        mode: 'run',
        carried: [earlier, args.message],
        release: () => {
          released++
        },
      }
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      // Model the runner's accepted-transcript persistence by stable message ID.
      for (const message of args.messages) acceptedIds.add(message.id)

      return { status: 'completed' }
    },
  })
  await (
    await startThreadTurn(data)
  ).run
  await (
    await startThreadTurn({ ...data, messageId: earlier.id, prompt: earlier.renderedText })
  ).run
  await (
    await startThreadTurn(data)
  ).run
  expect(runs).toHaveLength(1)
  expect(claims).toHaveLength(1)
  expect(released).toBe(1)
  expect(runs[0]?.messages.map((message) => message.id)).toEqual([
    'prior',
    earlier.id,
    data.messageId,
  ])
  expect(runs[0]?.messages[1]).toMatchObject({
    role: 'user',
    metadata: earlier.metadata,
    parts: [{ type: 'text', text: earlier.renderedText }],
  })
})

test('resource events preserve approval handling and are marked autonomous', async () => {
  const metadata = {
    version: 1 as const,
    sender: { type: 'system' as const, id: 'github', displayName: 'GitHub' },
    source: 'agent.resource' as const,
    resourceUrl: 'https://github.com/nuphos/nuphos/pull/186',
    sentAt: '2026-10-11T00:00:00Z',
  }

  await executeConversationTurn(
    data,
    source,
    'GitHub check_suite.completed.',
    'agent.resource',
    metadata,
  )
  expect(runs[0]).toMatchObject({
    origin: 'trigger',
    source: 'agent.resource',
    sessionId: 'target',
  })
  expect(claims[0]?.message.source).toBe('agent.resource')
  expect(claims[0]?.message.metadata).toEqual(metadata)
  expect(runs[0]?.messages[1]).toMatchObject({
    metadata,
    parts: [{ type: 'text', text: 'GitHub check_suite.completed.' }],
  })
})
