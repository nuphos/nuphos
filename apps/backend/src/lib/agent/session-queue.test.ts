import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import Redis from 'ioredis'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useBoxWake } from '@/lib/test/doubles/box-wake'
import { config } from '@/config'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useRedis } from '@/lib/test/doubles/redis'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { OpenAbRpcError } from '@/lib/claude-code-preview/openab-acp-errors'
import * as previewToken from '@/lib/claude-code-preview/mcp-token'
import * as runtimeCatalog from '@/lib/claude-code-preview/runtime-catalog'
import { refusal, resentAfter } from '@/lib/claude-code-preview/runtime-refusal'
import { AppError } from '@/lib/errors'
import * as lifecycle from '@/lib/lifecycle'
import { createAgentRun } from '@/routes/agent/run-registry'
import { acceptAgentRun } from '@/routes/agent/turn-start-frame'

import { startConversationTurn } from './conversation-turn'
import { createMessageMetadata } from './message-attribution'
import { parseMessageMetadata, systemSender } from './message-metadata'
import { reorderPendingUserMessages } from './pending-reorder'
import { startQueuedTurn } from './queued-turn'
import {
  buildPendingUserMessage,
  clearPendingUserMessages,
  enqueuePendingUserMessage,
  QUEUED_SESSIONS_KEY,
  removePendingUserMessage,
} from './pending-messages'
import {
  hasQueuedTranscriptMessage,
  hasWaitingMessageFrom,
  listPendingUserMessages,
  queueHead,
  takeTurnQueue,
  requeuePendingAtHead,
  takeLaunched,
  takePendingUserMessages,
} from './pending-queue'
import {
  installQueuedTurnStarter,
  requeueTurnQueue,
  sessionReleased,
  sweepQueuedSessions,
  waitingOutRefusal,
} from './session-released'
import * as failedRuns from './trigger-failed-runs'
import { installTurnRunner, resetTurnRunner } from './turn-runner'

import type { AgentConversation } from './db'
import type { PendingUserMessage, QueuedChatTurn } from './pending-message-types'
import type { SignInRequest } from './sign-in-request'
import type { TurnRunner } from './turn-runner'

const OWNER = 'owner'
const SESSION = 'queue-session'
const conversation = {
  sessionId: SESSION,
  userId: OWNER,
  teamId: 'team',
  firstMessage: 'Start',
  participantIds: ['teammate'],
} as AgentConversation
let runtimeSend = true
let runtimeDetached = false
let released = 0
const runs: Parameters<TurnRunner['runAgentForTrigger']>[0][] = []
const launched: PendingUserMessage[] = []
const kept: {
  sessionId: string
  messages: { id: string; role: string; parts: unknown[]; metadata?: unknown }[]
}[] = []

let member = true
let boxOffline = false
const wakes: (string | undefined)[] = []
let fakeRedis: unknown = null
let signInRequest: SignInRequest | null = null
let conversationRuntime = 'managed-1'
/** The runtime a conversation is on when no sign-in ask names one. */
let usageRuntime: string | undefined

useRedis({
  withRedis: (async (op: (client: unknown) => unknown) =>
    fakeRedis ? op(fakeRedis) : null) as never,
  // One replica per backstop tick is covered in queue-backstop.test.ts.
  claimRun: async () => true,
})

useIdentity({
  getTeamMembership: async () => (member ? ({ role: 'MEMBER' } as never) : null),
})
useAgentDb({
  agentMessages: () => ({ findOne: async () => null, find: () => ({ toArray: async () => [] }) }),
  getConversationBySessionId: async () => ({
    ...conversation,
    claudeCodePreview: {} as never,
    // On the agent the ask is about, unless a test moves it.
    ...(usageRuntime ? { runtimeId: usageRuntime } : {}),
    ...(signInRequest ? { signInRequest, runtimeId: conversationRuntime } : {}),
  }),
  getConversationWithMessages: async () => ({ conversation, messages: [] }),
  appendConversationMessages: async (args) => {
    kept.push(args)

    return true
  },
})
useBoxWake({
  wakeOfflineBox: async (runtimeId) => {
    wakes.push(runtimeId)

    return boxOffline
  },
})
useSessionExecutionState({
  conversationExecutionState: async () =>
    runtimeDetached
      ? { state: 'disconnected' }
      : {
          schemaVersion: 2,
          state: runtimeSend ? 'idle' : 'active',
          actions: { send: runtimeSend, cancel: !runtimeSend, steer: !runtimeSend },
        },
})

function chatTurn(text: string): QueuedChatTurn {
  return {
    streamId: `stream-${text}`,
    message: { id: `ui-${text}`, role: 'user', parts: [{ type: 'text', text }] },
    locale: 'en',
    localTools: true,
  }
}

test.each(['app', 'mcp'])("a message an agent token sent as '%s' ends no wait", async (source) => {
  const metadata = parseMessageMetadata(
    await createMessageMetadata(OWNER, 'nuphos', undefined, {
      id: 'token-1',
      kind: 'agent',
      name: 'Helper',
    } as never),
  )

  await queue({ ...human('from an agent'), source, metadata })
  expect(await hasWaitingMessageFrom(OWNER, SESSION, OWNER)).toBe(false)
  // The same send by the owner still ends their wait.
  await queue({
    ...human('from the owner'),
    source,
    metadata: parseMessageMetadata(await createMessageMetadata(OWNER, 'nuphos')),
  })
  expect(await hasWaitingMessageFrom(OWNER, SESSION, OWNER)).toBe(true)
})

function human(text: string, actorUserId = OWNER): PendingUserMessage {
  return {
    ...buildPendingUserMessage({ renderedText: text, source: 'app', actorUserId }),
    chat: chatTurn(text),
  }
}

const agent = (text: string) =>
  buildPendingUserMessage({ renderedText: text, source: 'agent.thread', actorUserId: OWNER })

async function queue(...messages: PendingUserMessage[]) {
  for (const message of messages) await enqueuePendingUserMessage(OWNER, SESSION, message)
}

const waiting = async () =>
  (await listPendingUserMessages(OWNER, SESSION)).map((message) => message.renderedText)

beforeEach(() => {
  member = true
  signInRequest = null
  conversationRuntime = 'managed-1'
  boxOffline = false
  wakes.length = 0
  runtimeSend = true
  runtimeDetached = false
  released = 0
  runs.length = 0
  launched.length = 0
  kept.length = 0
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'completed' }
    },
    // A turn that runs to its end takes the send it was launched with.
    launchQueuedChatTurn: async (_conversation, item) => {
      launched.push(item)
      await takeLaunched(OWNER, SESSION, item)
    },
  })
})
afterEach(async () => {
  resetTurnRunner()
  await clearPendingUserMessages(OWNER, SESSION)
})

test('the head of the queue is the oldest transcript message; an app send runs alone', () => {
  const a = agent('a')
  const b = agent('b')
  const h = human('h')
  const c = agent('c')
  const slack = buildPendingUserMessage({ renderedText: 's', source: 'slack', actorUserId: OWNER })

  expect(queueHead([slack, a, b, h, c], OWNER)).toEqual([a, b])
  expect(queueHead([h, a], OWNER)).toEqual([h])
  // Agent messages from different sending sessions run in one turn.
  const other = {
    ...agent('other'),
    metadata: { sender: { type: 'agent', id: 'other-session' } } as never,
  }

  expect(queueHead([a, other, b], OWNER)).toEqual([a, other, b])
  // A resource event runs in the same turn as agent messages.
  const event = { ...agent('event'), source: 'agent.resource' }

  expect(queueHead([a, event, b], OWNER)).toEqual([a, event, b])
  // An older client's steering message from a teammate is never a head.
  expect(queueHead([{ ...agent('t'), source: 'app', actorUserId: 'teammate' }], OWNER)).toEqual([])
})

test('a person who sent first runs first, as their own chat turn', async () => {
  const first = human('send first')

  await queue(first, agent('agent later'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched.map((item) => item.id)).toEqual([first.id])
  expect(launched[0]?.chat?.streamId).toBe('stream-send first')
  expect(runs).toHaveLength(0)
  // The chat turn holds the claim until it ends.
  expect(released).toBe(0)
  expect(await waiting()).toEqual(['agent later'])
})

test('agent messages at the head run together; the person behind them goes next', async () => {
  await queue(agent('a'), agent('b'), human('h'), agent('c'))
  await startQueuedTurn(OWNER, SESSION)

  expect(runs).toHaveLength(1)
  expect(runs[0]?.messages.map((message) => message.parts)).toEqual([
    [{ type: 'text', text: 'a' }],
    [{ type: 'text', text: 'b' }],
  ])
  expect(released).toBe(1)
  expect(await waiting()).toEqual(['h', 'c'])
})

test("a resource event, a Task's report and the owner's steering run in one turn", async () => {
  const event = buildPendingUserMessage({
    renderedText: 'event',
    source: 'agent.resource',
    actorUserId: OWNER,
  })
  const steer = buildPendingUserMessage({
    renderedText: 'steer',
    source: 'app',
    actorUserId: OWNER,
  })

  await queue(event, agent('report'), steer)
  await startQueuedTurn(OWNER, SESSION)

  expect(runs).toHaveLength(1)
  expect(runs[0]?.messages.map((message) => message.parts)).toEqual([
    [{ type: 'text', text: 'event' }],
    [{ type: 'text', text: 'report' }],
    [{ type: 'text', text: 'steer' }],
  ])
  expect(await waiting()).toEqual([])
})

test("a teammate's message runs with the teammate as its sender", async () => {
  await queue(human('from a teammate', 'teammate'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched[0]?.actorUserId).toBe('teammate')
})

test('a runtime busy with work outside any backend turn leaves the queue alone', async () => {
  runtimeSend = false
  await queue(human('wait'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched).toHaveLength(0)
  expect(released).toBe(0)
  expect(await waiting()).toEqual(['wait'])
})

test('a requeue forgets an earlier wait on the computer unless this try made it', async () => {
  const offlineSince = new Date(Date.now() - 61_000).toISOString()

  await requeueTurnQueue(OWNER, SESSION, [{ ...human('carried'), offlineSince }], {
    ...human('head'),
    offlineSince,
    attempts: 1,
  })
  const [head, carried] = await listPendingUserMessages(OWNER, SESSION)

  expect(head?.attempts).toBe(2)
  expect([head?.offlineSince, carried?.offlineSince]).toEqual([undefined, undefined])
})

test('a refused queued turn goes back to the front of the queue', async () => {
  const refused = human('refused')

  await queue(agent('behind'))
  await requeueTurnQueue(OWNER, SESSION, [], refused)

  expect(await waiting()).toEqual(['refused', 'behind'])
})

test('a usage reset days away is looked at again within the hour, in case it comes early', async () => {
  const before = Date.now()

  await requeueTurnQueue(OWNER, SESSION, [], human('limited'), {
    usage: { until: new Date(before + 5 * 86_400_000).toISOString() },
  })
  const until = Date.parse((await listPendingUserMessages(OWNER, SESSION))[0]?.retryAfter ?? '')

  expect(until - before).toBeGreaterThan(59 * 60_000)
  expect(until - Date.now()).toBeLessThanOrEqual(60 * 60_000)
})

test('a usage-limit refusal marks the head as held, and its next ordinary refusal clears it', async () => {
  const until = new Date(Date.now() + 3_600_000).toISOString()

  await requeueTurnQueue(OWNER, SESSION, [], human('limited'), { usage: { until } })
  const [held] = await listPendingUserMessages(OWNER, SESSION)

  expect(held?.usageHold).toEqual({ until })
  await removePendingUserMessage(OWNER, SESSION, held?.id ?? '')
  await requeueTurnQueue(OWNER, SESSION, [], held)
  expect((await listPendingUserMessages(OWNER, SESSION))[0]?.usageHold).toBeUndefined()
})

test("the user's own queued message refused for usage goes back held", async () => {
  const { requeueUnsent } = await import('@/routes/agent/chat-preview-run')
  const turn = {
    userId: OWNER,
    teamId: 'team',
    sessionId: SESSION,
    queued: human('limited'),
    endpoint: {},
  } as Parameters<typeof requeueUnsent>[0]

  // Launched from the queue, it waits there while its turn starts.
  await queue(turn.queued!)
  const outOfUsage = new OpenAbRpcError(
    "**Internal Error** (code: -32603)\nInternal error: You've hit your session limit · resets 8:10am (UTC)",
    -32603,
  )

  await requeueUnsent(turn, [], [], false, outOfUsage)
  expect((await listPendingUserMessages(OWNER, SESSION))[0]?.usageHold).toEqual({ unknownTries: 1 })
})

test('a queued send stays listed, with its hold, while its turn starts', async () => {
  const until = new Date(Date.now() + 3_600_000).toISOString()
  let during: PendingUserMessage[] = []

  await queue({ ...human('held'), attempts: 1, usageHold: { until } })
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    runAgentForTrigger: async () => ({ status: 'completed' }),
    launchQueuedChatTurn: async () => {
      during = await listPendingUserMessages(OWNER, SESSION)
    },
  })
  await startQueuedTurn(OWNER, SESSION)

  expect(during.map((message) => message.renderedText)).toEqual(['held'])
  expect(during[0]?.usageHold).toEqual({ until })
})

test('a send taken back while its turn starts is not put back when the runtime refuses it', async () => {
  const send = human('taken back')

  await queue(send)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    runAgentForTrigger: async () => ({ status: 'completed' }),
    launchQueuedChatTurn: async () => {
      // The sender takes it back while it starts; the DELETE finds it.
      expect(await removePendingUserMessage(OWNER, SESSION, send.id)).toBe(true)
      throw refusal('Running tools…')
    },
  })
  await startQueuedTurn(OWNER, SESSION)

  expect(await waiting()).toEqual([])
})

test('a refused send that still waits is counted where it is, ahead of what queued behind it', async () => {
  const send = human('refused')

  await queue(send)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    runAgentForTrigger: async () => ({ status: 'completed' }),
    launchQueuedChatTurn: async () => {
      await enqueuePendingUserMessage(OWNER, SESSION, agent('behind'))
      throw refusal('Running tools…')
    },
  })
  await startQueuedTurn(OWNER, SESSION)
  const queued = await listPendingUserMessages(OWNER, SESSION)

  expect(queued.map((message) => message.renderedText)).toEqual(['refused', 'behind'])
  expect(queued[0]?.attempts).toBe(1)
})

test('a send that once waited for its computer still counts the refusals of its turn', async () => {
  const { requeueUnsent } = await import('@/routes/agent/chat-preview-run')

  await queue({ ...human('refused'), offlineSince: new Date().toISOString() })
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    runAgentForTrigger: async () => ({ status: 'completed' }),
    launchQueuedChatTurn: async (_conversation, item) => {
      const turn = { userId: OWNER, teamId: 'team', sessionId: SESSION, queued: item, endpoint: {} }

      await requeueUnsent(
        turn as Parameters<typeof requeueUnsent>[0],
        [],
        [],
        false,
        refusal('Running tools…'),
      )
    },
  })
  for (let tries = 0; tries < 3; tries++) await startQueuedTurn(OWNER, SESSION)
  const [waiting] = await listPendingUserMessages(OWNER, SESSION)

  expect([waiting?.attempts, waiting?.offlineSince]).toEqual([3, undefined])
  expect(waiting?.retryAfter).toBeDefined()
})

test('a send whose turn could not get its access does not stay marked as offline', async () => {
  const { previewTurnAccess } = await import('@/routes/agent/chat-preview-access')
  const send = { ...human('held'), offlineSince: new Date().toISOString() }
  const args = { userId: OWNER, teamId: 'team', sessionId: SESSION, queued: send, endpoint: {} }
  // Minting the turn's token fails, as in a signing outage.
  const mint = spyOn(previewToken, 'mintPreviewMcpToken').mockRejectedValue(new Error('no key'))

  await queue(send)
  await expect(
    previewTurnAccess(
      { ...args, endpoint: { backendUrl: 'https://backend.example' } } as unknown as Parameters<
        typeof previewTurnAccess
      >[0],
      { carried: [], clearActiveTurn: async () => {}, accessOptions: {} } as unknown as Parameters<
        typeof previewTurnAccess
      >[1],
      () => {},
    ),
  ).rejects.toThrow('no key')
  mint.mockRestore()
  const [waiting] = await listPendingUserMessages(OWNER, SESSION)

  expect([waiting?.attempts, waiting?.offlineSince]).toEqual([1, undefined])
})

test("a queued send's agent out of usage after it was taken back does not bring it back", async () => {
  const { requeueUnsent } = await import('@/routes/agent/chat-preview-run')
  const send = human('taken back')
  const turn = {
    userId: OWNER,
    teamId: 'team',
    sessionId: SESSION,
    queued: send,
    endpoint: {},
  } as Parameters<typeof requeueUnsent>[0]

  await queue(send, agent('behind'))
  await removePendingUserMessage(OWNER, SESSION, send.id)
  await requeueUnsent(
    turn,
    [],
    [],
    false,
    new OpenAbRpcError(
      "Internal error: You've hit your weekly limit · resets Nov 25, 3am (UTC)",
      -32603,
    ),
  )

  expect(await waiting()).toEqual(['behind'])
})

test('a turn that ends takes the send it ran, but not the one it put back counted', async () => {
  const send = human('ran')

  await queue(send, agent('behind'))
  await takeLaunched(OWNER, SESSION, send)
  expect(await waiting()).toEqual(['behind'])

  await queue(send)
  await requeueTurnQueue(OWNER, SESSION, [], send, { waiting: true })
  await takeLaunched(OWNER, SESSION, send)
  expect((await listPendingUserMessages(OWNER, SESSION)).map((m) => [m.id, m.attempts])).toEqual([
    [send.id, 1],
    [expect.any(String), undefined],
  ])
})

test('a head stored before refusedAt still waits out its own releases', () => {
  const head = {
    ...human('stored earlier'),
    retryAfter: new Date(Date.now() + 5 * 60_000 - 1_000).toISOString(),
  }

  expect(waitingOutRefusal(head, true)).toBe(true)
  expect(
    waitingOutRefusal({ ...head, retryAfter: new Date(Date.now() + 60_000).toISOString() }, true),
  ).toBe(false)
})

test("releasing the session starts the queue for a teammate's message too", async () => {
  const started: string[] = []

  installQueuedTurnStarter(async (_userId, sessionId) => {
    started.push(sessionId)
  })
  try {
    await enqueuePendingUserMessage(OWNER, 'released-session', human('from a teammate', 'teammate'))
    sessionReleased(OWNER, 'released-session')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toEqual(['released-session'])
  } finally {
    installQueuedTurnStarter(startQueuedTurn)
    await clearPendingUserMessages(OWNER, 'released-session')
  }
})

test("an older client's steering message from a teammate never runs as the owner", async () => {
  const legacy = buildPendingUserMessage({
    renderedText: 'teammate steer',
    source: 'app',
    actorUserId: 'teammate',
  })

  await queue(legacy, agent('owner agent'))
  await startQueuedTurn(OWNER, SESSION)

  expect(runs).toHaveLength(1)
  expect(runs[0]?.messages.map((message) => message.parts)).toEqual([
    [{ type: 'text', text: 'owner agent' }],
  ])
  expect(await waiting()).toEqual(['teammate steer'])
})

test('an offline Box keeps the queue waiting, uncounted, until it is back', async () => {
  boxOffline = true
  await queue(human('wait for the box'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched).toHaveLength(0)
  expect((await listPendingUserMessages(OWNER, SESSION))[0]?.attempts).toBeUndefined()
  expect(wakes).toHaveLength(1)
  expect(released).toBe(1)

  boxOffline = false
  await startQueuedTurn(OWNER, SESSION)

  expect(launched.map((item) => item.renderedText)).toEqual(['wait for the box'])
})

test('a launch that fails puts the message back at the head, counted', async () => {
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
    },
    launchQueuedChatTurn: async () => {
      throw new Error('runtime lookup failed')
    },
  })
  await queue(human('retry me'), agent('behind'))
  await startQueuedTurn(OWNER, SESSION)

  const [head] = await listPendingUserMessages(OWNER, SESSION)

  expect(await waiting()).toEqual(['retry me', 'behind'])
  expect(head?.attempts).toBe(1)
  expect(released).toBe(1)
})

test('a message refused many times, or waiting for hours, still runs in its turn', async () => {
  await queue(
    { ...human('refused'), attempts: 9 },
    { ...agent('old'), receivedAt: new Date(Date.now() - 5 * 60 * 60_000).toISOString() },
  )
  await startQueuedTurn(OWNER, SESSION)

  expect(launched.map((item) => item.renderedText)).toEqual(['refused'])
  expect(await waiting()).toEqual(['old'])
})

test("a sender who left the conversation's team is not spoken for, and the send stays visible", async () => {
  member = false
  await queue(human('gone', 'teammate'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched).toHaveLength(0)
  expect(await waiting()).toEqual([])
  expect(kept).toHaveLength(1)
  expect(kept[0]?.sessionId).toBe(SESSION)
  // The reason is Nuphos's own message, never the agent's reply.
  expect(kept[0]?.messages.map((message) => message.role)).toEqual(['user', 'user'])
  expect(kept[0]?.messages[1]?.metadata).toMatchObject({
    source: 'agent.resource',
    sender: { type: 'system', id: 'nuphos' },
  })
  expect(kept[0]?.messages[0]?.id).toBe('ui-gone')
  expect(JSON.stringify(kept[0]?.messages[1]?.parts)).toContain('can no longer reply')
})

test('a send whose agent cannot run it is kept with the reason instead of retried forever', async () => {
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    launchQueuedChatTurn: async () => {
      throw new AppError(404, 'agent_runtime_not_found', 'Its agent was deleted.')
    },
  })
  await queue(human('orphan'), human('next'))
  await startQueuedTurn(OWNER, SESSION)

  expect(await waiting()).toEqual(['next'])
  expect(JSON.stringify(kept[0]?.messages[1]?.parts)).toContain('Its agent was deleted.')
})

// Each answers 409, as a busy runtime does, but only a person ends them, not time.
for (const failure of [
  new AppError(409, 'runtime_login_required', 'Sign in to Claude Code on that computer.'),
  new AppError(409, 'runtime_not_installed', 'Claude Code 1.0.0 is too old to run here.'),
  new AppError(409, 'runtime_disabled', 'This conversation’s agent is disabled.'),
  new AppError(409, 'claude_code_setup_required', 'Add a runtime on the Runtimes page.'),
]) {
  test(`a send refused with "${failure.message}" is kept with the reason, not retried`, async () => {
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
      launchQueuedChatTurn: async () => {
        throw failure
      },
    })
    await queue(human('refused'), human('next'))
    await startQueuedTurn(OWNER, SESSION)

    expect(await waiting()).toEqual(['next'])
    expect(JSON.stringify(kept[0]?.messages[1]?.parts)).toContain(failure.message)
  })
}

for (const failure of [
  new Error('Mongo blip'),
  new AppError(503, 'runtime_unavailable', 'Unavailable'),
  new AppError(408, 'timeout', 'Timed out'),
  new AppError(409, 'runtime_not_accepting_message', 'Busy'),
  new AppError(425, 'too_early', 'Too early'),
  new AppError(429, 'rate_limited', 'Slow down'),
]) {
  test(`a send that fails to start with "${failure.message}" goes back to the head of the queue`, async () => {
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
      launchQueuedChatTurn: async () => {
        throw failure
      },
    })
    await queue(human('retry'), human('next'))
    await startQueuedTurn(OWNER, SESSION)

    expect(await waiting()).toEqual(['retry', 'next'])
    expect(kept).toEqual([])
  })
}

test('a send that keeps failing to start is retried for the grace, then kept with the reason', async () => {
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    launchQueuedChatTurn: async () => {
      throw new Error('runtime lookup failed')
    },
  })
  await queue(human('broken'), human('next'))
  await startQueuedTurn(OWNER, SESSION)

  // The first failure starts the grace.
  expect(await waiting()).toEqual(['broken', 'next'])
  expect((await listPendingUserMessages(OWNER, SESSION))[0]?.offlineSince).toBeString()

  // Still failing a minute later: its sender is told, and the queue moves on.
  await clearPendingUserMessages(OWNER, SESSION)
  await queue(
    { ...human('broken'), offlineSince: new Date(Date.now() - 61_000).toISOString() },
    human('next'),
  )
  await startQueuedTurn(OWNER, SESSION)

  // The notice says so in its own words: an internal error's text is for the log only.
  const notice = JSON.stringify(kept[0]?.messages[1]?.parts)

  expect(await waiting()).toEqual(['next'])
  expect(notice).toContain('the server could not start it. Send it again.')
  expect(notice).not.toContain('runtime lookup failed')
})

test('a server error past the grace is reported in plain words, not its own text', async () => {
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    launchQueuedChatTurn: async () => {
      throw new AppError(503, 'runtime_unavailable', 'Unavailable')
    },
  })
  await queue({ ...human('broken'), offlineSince: new Date(Date.now() - 61_000).toISOString() })
  await startQueuedTurn(OWNER, SESSION)

  const notice = JSON.stringify(kept[0]?.messages[1]?.parts)

  expect(await waiting()).toEqual([])
  expect(notice).toContain('the server could not start it. Send it again.')
  expect(notice).not.toContain('Unavailable')
})

test('a busy runtime is waited for past the grace', async () => {
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    launchQueuedChatTurn: async () => {
      throw new AppError(409, 'runtime_not_accepting_message', 'Busy')
    },
  })
  await queue({ ...human('patient'), offlineSince: new Date(Date.now() - 61_000).toISOString() })
  await startQueuedTurn(OWNER, SESSION)

  expect(await waiting()).toEqual(['patient'])
  expect(kept).toEqual([])
})

test('a queued send waits out a reconnecting computer, then is kept with the reason', async () => {
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    launchQueuedChatTurn: async () => {
      throw new AppError(409, 'runtime_offline', 'The computer running this agent is offline.')
    },
  })
  await queue(human('blip'), human('next'))
  await startQueuedTurn(OWNER, SESSION)

  const [head] = await listPendingUserMessages(OWNER, SESSION)

  expect(await waiting()).toEqual(['blip', 'next'])
  expect(kept).toEqual([])
  expect(head?.offlineSince).toBeString()

  // Still offline a minute later: it is gone, and the sender is told.
  await clearPendingUserMessages(OWNER, SESSION)
  await queue(
    { ...human('gone'), offlineSince: new Date(Date.now() - 61_000).toISOString() },
    human('next'),
  )
  await startQueuedTurn(OWNER, SESSION)

  expect(await waiting()).toEqual(['next'])
  expect(JSON.stringify(kept[0]?.messages[1]?.parts)).toContain('is offline')
})

test('a queue whose runtime does not answer waits for it to reattach, then runs', async () => {
  runtimeDetached = true
  await queue(human('during the blip'), agent('behind'))
  await startQueuedTurn(OWNER, SESSION)

  const [head] = await listPendingUserMessages(OWNER, SESSION)

  // Nothing started and failed: both still wait, the head counted against the grace.
  expect(launched).toHaveLength(0)
  expect(runs).toHaveLength(0)
  expect(kept).toEqual([])
  expect(await waiting()).toEqual(['during the blip', 'behind'])
  expect(head?.offlineSince).toBeString()

  runtimeDetached = false
  await startQueuedTurn(OWNER, SESSION)

  expect(launched.map((item) => item.renderedText)).toEqual(['during the blip'])
  expect(await waiting()).toEqual(['behind'])
})

test('a runtime that has not reattached after the grace: the sender is told', async () => {
  runtimeDetached = true
  await queue(
    { ...human('gone'), offlineSince: new Date(Date.now() - 61_000).toISOString() },
    human('next'),
  )
  await startQueuedTurn(OWNER, SESSION)

  expect(launched).toHaveLength(0)
  expect(await waiting()).toEqual(['next'])
  expect(JSON.stringify(kept[0]?.messages[1]?.parts)).toContain('did not reconnect')
})

// #4006: a Trigger has no sender to tell, so a fire its computer never took is a missed run.
test("a Trigger's fire that outwaits its computer's grace is recorded as a missed run", async () => {
  const recorded = spyOn(failedRuns, 'recordFailedFires').mockResolvedValue()
  const fire = buildPendingUserMessage({
    renderedText: 'scheduled',
    source: 'agent.resource',
    actorUserId: OWNER,
    metadata: systemSender(
      { kind: 'trigger', triggerId: '6a0000000000000000000001' },
      'Nightly',
      '/t',
    ),
  })

  runtimeDetached = true
  await queue({ ...fire, offlineSince: new Date(Date.now() - 61_000).toISOString() })
  await startQueuedTurn(OWNER, SESSION)

  expect(await waiting()).toEqual([])
  expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ code: 'runtime_offline' }), [
    expect.objectContaining({ renderedText: 'scheduled' }),
  ])
  recorded.mockRestore()
})

test('two releases racing for one session start its head once', async () => {
  let held = false

  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => {
      if (held) return null
      held = true

      return () => {
        held = false
      }
    },
    launchQueuedChatTurn: async (_conversation, item) => {
      launched.push(item)
    },
  })
  await queue(human('once'), human('twice'))
  await Promise.all([startQueuedTurn(OWNER, SESSION), startQueuedTurn(OWNER, SESSION)])

  expect(launched.map((item) => item.renderedText)).toEqual(['once'])
})

test('with Redis, a take removes exactly its own messages', async () => {
  const list: string[] = []
  const client = {
    lrange: async () => [...list],
    lrem: async (_key: string, _count: number, value: string) => {
      const index = list.indexOf(value)

      if (index < 0) return 0
      list.splice(index, 1)

      return 1
    },
  }
  const enabled = config.redis.enabled

  fakeRedis = client
  config.redis.enabled = true
  try {
    const victim = { ...human('victim', 'teammate'), id: 'victim' }
    const attacker = { ...human('mine'), id: 'x|victim|' }

    list.push(JSON.stringify(victim), JSON.stringify(attacker))
    expect((await takePendingUserMessages(OWNER, SESSION, [attacker])).map((m) => m.id)).toEqual([
      'x|victim|',
    ])
    expect(list.map((raw) => (JSON.parse(raw) as PendingUserMessage).id)).toEqual(['victim'])
    // A second take of the same message finds nothing.
    expect(await takePendingUserMessages(OWNER, SESSION, [attacker])).toEqual([])
  } finally {
    fakeRedis = null
    config.redis.enabled = enabled
  }
})

test("a teammate's waiting steering message neither restarts the queue nor blocks it", async () => {
  let starts = 0

  installQueuedTurnStarter(async (userId, sessionId) => {
    starts++
    await startQueuedTurn(userId, sessionId)
  })
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    // A real claim's release announces the release, as run-admission does.
    claimAgentRunForSession: async () => () => {
      released++
      sessionReleased(OWNER, 'f9-session')
    },
  })
  try {
    await enqueuePendingUserMessage(OWNER, 'f9-session', {
      ...buildPendingUserMessage({
        renderedText: 'legacy',
        source: 'app',
        actorUserId: 'teammate',
      }),
    })
    expect(await hasQueuedTranscriptMessage(OWNER, 'f9-session')).toBe(false)
    sessionReleased(OWNER, 'f9-session')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(starts).toBe(0)
    // The teammate's own turn still takes it.
    expect(
      (await takeTurnQueue(OWNER, 'f9-session', 'teammate')).map((m) => m.renderedText),
    ).toEqual(['legacy'])
  } finally {
    installQueuedTurnStarter(startQueuedTurn)
    await clearPendingUserMessages(OWNER, 'f9-session')
  }
})

test("an agent message never joins or interrupts a person's turn; it runs next as its own", async () => {
  const report = buildPendingUserMessage({
    renderedText: 'CI passed',
    source: 'agent.thread',
    actorUserId: OWNER,
    metadata: { sender: { type: 'agent', id: 'reviewer' } } as never,
  })

  await queue(report)
  // The person's running turn folds nothing in and keeps its pending approval.
  expect(await takeTurnQueue(OWNER, SESSION, OWNER)).toEqual([])
  expect(await hasWaitingMessageFrom(OWNER, SESSION, OWNER)).toBe(false)
  // Their own next message would supersede it.
  await queue(human('wait, use staging'))
  expect(await hasWaitingMessageFrom(OWNER, SESSION, OWNER)).toBe(true)
  await clearPendingUserMessages(OWNER, SESSION)
  // After the turn, the report runs as its own turn.
  await queue(report)
  await startQueuedTurn(OWNER, SESSION)
  expect(runs).toHaveLength(1)
  expect(runs[0]?.source).toBe('agent.thread')
  expect(await waiting()).toEqual([])
})

test('after a restart the backstop starts a waiting queue, at most once per interval', async () => {
  const started: string[] = []

  installQueuedTurnStarter(async (_userId, sessionId) => {
    started.push(sessionId)
  })
  try {
    await enqueuePendingUserMessage(OWNER, 'backstop-session', human('left waiting'))
    await sweepQueuedSessions('0')
    await sweepQueuedSessions('0')
    await new Promise((resolve) => setTimeout(resolve, 20))
    // A sweep starts every waiting queue in the process, including ones other
    // test files share, so only this session's starts are under test.
    expect(started.filter((id) => id === 'backstop-session')).toEqual(['backstop-session'])
  } finally {
    installQueuedTurnStarter(startQueuedTurn)
    await clearPendingUserMessages(OWNER, 'backstop-session')
  }
})

test('with Redis, the backstop finds a waiting queue without scanning the keyspace', async () => {
  const lists = new Map<string, string[]>()
  const sets = new Map<string, Set<string>>()
  const commands: string[] = []
  const members = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key)!
  const store: Record<string, (...args: never[]) => Promise<unknown>> = {
    // The enqueue script:
    eval: async (script: string, _keys: number, key: string, index: string, ...rest: string[]) => {
      // The backstop drops the entry of a queue that is gone: ARGV = index entry.
      if (script.startsWith("if redis.call('EXISTS'"))
        return lists.has(key) ? 0 : Number(members(index).delete(rest[0]!))
      const [, raw, , member] = rest // KEYS[3] = seen id

      members(index).add(member!)
      lists.set(key, [...(lists.get(key) ?? []), raw!])

      return 1
    },
    lrange: async (key: string) => lists.get(key) ?? [],
    // Synchronous, like ioredis: commands queue on it until exec().
    pipeline: (() => {
      const reads: string[] = []
      const write: { lrange: (key: string) => unknown; exec: () => Promise<unknown[]> } = {
        lrange: (key: string) => {
          reads.push(key)

          return write
        },
        exec: async () => reads.map((key) => [null, lists.get(key) ?? []]),
      }

      return write
    }) as never,
    exists: async (key: string) => (lists.has(key) ? 1 : 0),
    del: async (key: string) => Number(lists.delete(key)),
    sadd: async (key: string, ...values: string[]) => values.map((v) => members(key).add(v)),
    srem: async (key: string, ...values: string[]) => values.map((v) => members(key).delete(v)),
    sscan: async (key: string) => ['0', [...members(key)]],
    scan: async () => ['0', [...lists.keys()]],
  }
  const started: string[] = []
  const enabled = config.redis.enabled

  fakeRedis = new Proxy(store, {
    get: (target, name: string) => {
      commands.push(name)

      return target[name]
    },
  })
  config.redis.enabled = true
  installQueuedTurnStarter(async (_userId, sessionId) => {
    started.push(sessionId)
  })
  try {
    await enqueuePendingUserMessage(OWNER, 'indexed-session', human('left waiting'))
    await sweepQueuedSessions('0')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started.filter((id) => id === 'indexed-session')).toEqual(['indexed-session'])
    expect(commands).not.toContain('scan')
    // An emptied queue leaves the index.
    await clearPendingUserMessages(OWNER, 'indexed-session')
    await sweepQueuedSessions('0')
    expect([...sets.values()].flatMap((set) => [...set])).toEqual([])
  } finally {
    installQueuedTurnStarter(startQueuedTurn)
    fakeRedis = null
    config.redis.enabled = enabled
  }
})

// Lua and MULTI need a real Redis; CI sets TEST_REDIS_URL.
const realRedis = process.env.TEST_REDIS_URL ? new Redis(process.env.TEST_REDIS_URL) : null

test.skipIf(!realRedis)(
  'with Redis, a refused send is counted in place, one taken back stays gone, and a turn takes only what it ran',
  async () => {
    const client = realRedis!
    const session = 'redis-requeue'
    const key = `atlas:agentrun-pending:${OWNER}:${session}`
    const stored = async () =>
      (await listPendingUserMessages(OWNER, session)).map((m) => [m.renderedText, m.attempts])
    const launch = async () => {
      const [head] = await listPendingUserMessages(OWNER, session)

      return { ...head!, chat: head!.chat! }
    }
    const enabled = config.redis.enabled

    fakeRedis = client
    config.redis.enabled = true
    installQueuedTurnStarter(async () => {})
    try {
      // A take removes exactly its own message.
      const victim = { ...human('victim', 'teammate'), id: 'victim' }
      const attacker = { ...human('mine'), id: 'x|victim|' }

      await enqueuePendingUserMessage(OWNER, session, victim)
      await enqueuePendingUserMessage(OWNER, session, attacker)
      expect((await takePendingUserMessages(OWNER, session, [attacker])).map((m) => m.id)).toEqual([
        'x|victim|',
      ])
      expect(await stored()).toEqual([['victim', undefined]])
      await client.del(key)

      await enqueuePendingUserMessage(OWNER, session, human('sent'))
      await enqueuePendingUserMessage(OWNER, session, human('behind'))
      const sent = await launch()

      // Refused while still listed: counted in place, ahead of what waited behind it.
      await requeueTurnQueue(OWNER, session, [], sent, { waiting: true })
      expect(await stored()).toEqual([
        ['sent', 1],
        ['behind', undefined],
      ])
      // The refused turn's end leaves the counted copy; the retry's end takes it.
      await takeLaunched(OWNER, session, sent)
      expect(await stored()).toEqual([
        ['sent', 1],
        ['behind', undefined],
      ])
      await takeLaunched(OWNER, session, await launch())
      expect(await stored()).toEqual([['behind', undefined]])

      // Taken back while it started, then refused: not put back.
      const head = await launch()

      await takePendingUserMessages(OWNER, session, [head])
      await requeueTurnQueue(OWNER, session, [], head, { waiting: true })
      expect(await stored()).toEqual([])

      // A requeue sets no expiry.
      await requeuePendingAtHead(OWNER, session, [human('alone')])
      expect(await client.ttl(key)).toBe(-1)
    } finally {
      installQueuedTurnStarter(startQueuedTurn)
      fakeRedis = null
      config.redis.enabled = enabled
      await client.del(key)
      await client.srem(QUEUED_SESSIONS_KEY, `${OWNER}:${session}`)
    }
  },
)

test.skipIf(!realRedis)(
  'with Redis, a reorder swaps places in one step, and a take racing it loses nothing',
  async () => {
    const client = realRedis!
    const session = 'redis-reorder'
    const key = `atlas:agentrun-pending:${OWNER}:${session}`
    const stored = async () =>
      (await listPendingUserMessages(OWNER, session)).map((m) => m.renderedText)
    const enabled = config.redis.enabled

    fakeRedis = client
    config.redis.enabled = true
    try {
      const [a1, b, a2, a3] = [human('a1'), human('b', 'teammate'), human('a2'), human('a3')]

      for (const message of [a1, b, a2, a3])
        await enqueuePendingUserMessage(OWNER, session, message)
      expect(await reorderPendingUserMessages(OWNER, session, [a3.id, a1.id])).toBe(true)
      expect(await stored()).toEqual(['a3', 'b', 'a2', 'a1'])
      // Repeated or missing ids change nothing.
      expect(await reorderPendingUserMessages(OWNER, session, [a1.id, a1.id])).toBe(false)
      expect(await reorderPendingUserMessages(OWNER, session, ['gone', a1.id])).toBe(false)
      expect(await stored()).toEqual(['a3', 'b', 'a2', 'a1'])

      // A take and a reorder at once: each message is either taken or still waits, once.
      const [taken] = await Promise.all([
        takePendingUserMessages(OWNER, session, [a3]),
        reorderPendingUserMessages(OWNER, session, [a1.id, a2.id, a3.id]),
      ])

      expect(taken.map((m) => m.id)).toEqual([a3.id])
      expect((await stored()).sort((a, b) => a.localeCompare(b))).toEqual(['a1', 'a2', 'b'])
      // A launched head is taken by its own value after a reorder moved it.
      expect(await reorderPendingUserMessages(OWNER, session, [a2.id, a1.id])).toBe(true)
      await takeLaunched(OWNER, session, a1)
      expect((await stored()).sort((a, b) => a.localeCompare(b))).toEqual(['a2', 'b'])
    } finally {
      fakeRedis = null
      config.redis.enabled = enabled
      await client.del(key)
      await client.srem(QUEUED_SESSIONS_KEY, `${OWNER}:${session}`)
    }
  },
)

test.skipIf(!realRedis)(
  'a queue and its index entry are stored in one write, so nothing between them can hide the queue',
  async () => {
    const client = realRedis!
    const sessions = ['atomic-enqueue', 'atomic-requeue']
    const started: string[] = []
    const enabled = config.redis.enabled

    // A separate index write fails, as if the replica died right after the queue write.
    fakeRedis = new Proxy(client, {
      get: (target, name) => {
        if (name === 'sadd') throw new Error('replica died after the queue write')
        const value: unknown = Reflect.get(target, name)

        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    config.redis.enabled = true
    installQueuedTurnStarter(async (_userId, sessionId) => {
      started.push(sessionId)
    })
    try {
      await enqueuePendingUserMessage(OWNER, 'atomic-enqueue', human('left waiting'))
      await requeuePendingAtHead(OWNER, 'atomic-requeue', [human('put back')])
      await sweepQueuedSessions('0')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(sessions.filter((id) => !started.includes(id))).toEqual([])
    } finally {
      installQueuedTurnStarter(startQueuedTurn)
      fakeRedis = null
      config.redis.enabled = enabled
      for (const sessionId of sessions) {
        await client.del(`atlas:agentrun-pending:${OWNER}:${sessionId}`)
        await client.srem(QUEUED_SESSIONS_KEY, `${OWNER}:${sessionId}`)
      }
      client.disconnect()
    }
  },
)

const REFUSED = 'refused-session'
const delivery = (messageId: string) =>
  startConversationTurn(
    { userId: OWNER, teamId: 'team', targetSessionId: REFUSED, messageId, locale: 'en' },
    { ...conversation, sessionId: REFUSED, claudeCodePreview: {} as never },
    'CI passed',
    'agent.thread',
    {} as never,
  )
const refusedWaiting = async () =>
  (await listPendingUserMessages(OWNER, REFUSED)).map((message) => message.id)

test('a delivery the runtime refuses mid-turn goes back to the queue and runs once it ends', async () => {
  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunOrEnqueue: async () => ({
      mode: 'run',
      carried: [],
      release: () => {
        released++
        sessionReleased(OWNER, REFUSED)
      },
    }),
    claimAgentRunForSession: async () => () => {
      released++
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      // A turn no backend run tracks, left by a replica that shut down.
      if (runs.length === 1) throw refusal('Running tools…')

      return { status: 'completed' }
    },
  })
  try {
    const { status, run } = await delivery('report')

    expect(status).toBe('started')
    await run
    await new Promise((resolve) => setTimeout(resolve, 50))
    // Not lost, and not restarted by the release that followed the refusal.
    expect(runs).toHaveLength(1)
    expect(await refusedWaiting()).toEqual(['report'])

    // The runtime's turn ends with no run to release the session; the retry starts it.
    await new Promise((resolve) => setTimeout(resolve, 2_200))
    expect(runs.map((run) => run.messages.at(-1)?.id)).toEqual(['report', 'report'])
    expect(await refusedWaiting()).toEqual([])
  } finally {
    await clearPendingUserMessages(OWNER, REFUSED)
  }
})

test('a queued turn the runtime refuses after its check goes back to the front, not restarted', async () => {
  const later = agent('later')

  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
      sessionReleased(OWNER, REFUSED)
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (runs.length > 1) return { status: 'completed' }
      // A continuation took the runtime after the check; a message arrives meanwhile.
      await enqueuePendingUserMessage(OWNER, REFUSED, later)
      throw refusal('Running tools…')
    },
  })
  try {
    const first = agent('first')

    await enqueuePendingUserMessage(OWNER, REFUSED, first)
    await startQueuedTurn(OWNER, REFUSED)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(runs).toHaveLength(1)
    expect(released).toBe(1)
    const queued = await listPendingUserMessages(OWNER, REFUSED)

    expect(queued.map((message) => message.id)).toEqual([first.id, later.id])
    expect(queued[0]?.attempts).toBe(1)
  } finally {
    await clearPendingUserMessages(OWNER, REFUSED)
  }
})

test('a queued turn that reaches a replica as it starts draining goes back to the queue and runs on another', async () => {
  const draining = spyOn(lifecycle, 'isShuttingDown').mockReturnValue(true)

  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
      sessionReleased(OWNER, REFUSED)
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      // The turn's run goes live as any trigger run's does (trigger-run-execute.ts).
      acceptAgentRun(createAgentRun(OWNER, REFUSED, `stream-${String(runs.length)}`), args.messages)

      return { status: 'completed' }
    },
  })
  try {
    const fire = agent('scheduled fire')

    await enqueuePendingUserMessage(OWNER, REFUSED, fire)
    await startQueuedTurn(OWNER, REFUSED)
    await new Promise((resolve) => setTimeout(resolve, 50))

    // Rejected by the draining replica: not lost, back at the head, and not run there.
    expect(runs).toHaveLength(1)
    expect((await listPendingUserMessages(OWNER, REFUSED)).map((message) => message.id)).toEqual([
      fire.id,
    ])

    // A replica that is not draining picks the queue up and runs it once.
    draining.mockReturnValue(false)
    await new Promise((resolve) => setTimeout(resolve, 2_200))
    expect(runs.map((run) => run.messages.at(-1)?.id)).toEqual([fire.id, fire.id])
    expect(await listPendingUserMessages(OWNER, REFUSED)).toEqual([])
  } finally {
    draining.mockRestore()
    await clearPendingUserMessages(OWNER, REFUSED)
  }
})

test('tries that found the agent host away do not count as a runtime refusing', async () => {
  // A host restart: the answer's turn finds it away three times, then finds it back
  // and still loading the session, once.
  const errors = [
    ...Array.from({ length: 3 }, () => new AppError(409, 'runtime_offline', 'Offline')),
    refusal('Loading the session…'),
  ]

  installQueuedTurnStarter(null)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    runAgentForTrigger: async (args) => {
      runs.push(args)
      const error = errors.shift()

      if (error) throw error

      return { status: 'completed' }
    },
  })
  try {
    await enqueuePendingUserMessage(OWNER, REFUSED, agent('answer'))
    for (let tries = 0; tries < 4; tries++) await startQueuedTurn(OWNER, REFUSED)

    expect((await listPendingUserMessages(OWNER, REFUSED))[0]?.retryAfter).toBeUndefined()
    // The next retry runs it.
    await startQueuedTurn(OWNER, REFUSED)
    expect(runs).toHaveLength(5)
    expect(await listPendingUserMessages(OWNER, REFUSED)).toEqual([])
  } finally {
    await clearPendingUserMessages(OWNER, REFUSED)
  }
})

test('a queued turn refused again and again waits minutes, on every replica, before rereading its history', async () => {
  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      throw refusal('Running tools…')
    },
  })
  try {
    // Two quick refusals already; this try is the third.
    await enqueuePendingUserMessage(OWNER, REFUSED, { ...agent('stuck'), attempts: 2 })
    await startQueuedTurn(OWNER, REFUSED)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const [head] = await listPendingUserMessages(OWNER, REFUSED)

    expect(head?.attempts).toBe(3)
    expect(Date.parse(head?.retryAfter ?? '') - Date.now()).toBeGreaterThan(4 * 60_000)

    // Another replica's backstop or a release starts the queue: no turn runs.
    await startQueuedTurn(OWNER, REFUSED)
    expect(runs).toHaveLength(1)
    expect(await refusedWaiting()).toHaveLength(1)
  } finally {
    await clearPendingUserMessages(OWNER, REFUSED)
  }
})

test('a release starts a queue waiting out refusals at once, since the runtime is free', async () => {
  const session = 'released-session'

  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
      sessionReleased(OWNER, session)
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (runs.length === 1) throw refusal('Running tools…')

      return { status: 'completed' }
    },
  })
  try {
    await enqueuePendingUserMessage(OWNER, session, { ...agent('stuck'), attempts: 2 })
    await startQueuedTurn(OWNER, session)
    // The refusal's own releases and the backstop all wait it out.
    sessionReleased(OWNER, session)
    await startQueuedTurn(OWNER, session)
    await new Promise((resolve) => setTimeout(resolve, 5_100))
    expect(runs).toHaveLength(1)
    expect((await listPendingUserMessages(OWNER, session))[0]?.retryAfter).toBeDefined()

    // The session's next run ends: its release starts the head straight away.
    sessionReleased(OWNER, session)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(runs).toHaveLength(2)
    expect(await listPendingUserMessages(OWNER, session)).toEqual([])
  } finally {
    await clearPendingUserMessages(OWNER, session)
  }
}, 10_000)

test('a queued turn whose agent is out of usage keeps the queue, and it runs once the agent can', async () => {
  const session = 'usage-limit-session'
  let limited = true

  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
      sessionReleased(OWNER, session)
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (limited)
        throw new OpenAbRpcError(
          "**Internal Error** (code: -32603)\nInternal error: You've hit your session limit · resets 8:10am (UTC)",
          -32603,
        )

      return { status: 'completed' }
    },
  })
  try {
    const sent = [agent('first'), agent('second'), agent('third')]

    for (const message of sent) await enqueuePendingUserMessage(OWNER, session, message)
    await startQueuedTurn(OWNER, session)
    await new Promise((resolve) => setTimeout(resolve, 50))

    // One try, and nothing is dropped or reported as not run.
    expect(runs).toHaveLength(1)
    expect(runs[0]?.waitsOutUsage).toBe(true)
    expect(kept).toEqual([])
    expect((await listPendingUserMessages(OWNER, session)).map((message) => message.id)).toEqual(
      sent.map((message) => message.id),
    )

    // Moved to an agent with usage left: the queue runs, once.
    limited = false
    await new Promise((resolve) => setTimeout(resolve, 2_200))
    expect(
      runs
        .at(-1)
        ?.messages.slice(-3)
        .map((message) => message.id),
    ).toEqual(sent.map((message) => message.id))
    expect(await listPendingUserMessages(OWNER, session)).toEqual([])
  } finally {
    await clearPendingUserMessages(OWNER, session)
  }
}, 10_000)

test('a queued turn whose provider key is past its total limit fails once and is not tried again', async () => {
  const session = 'total-limit-session'

  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
      sessionReleased(OWNER, session)
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      throw new OpenAbRpcError(
        '**Internal Error** (code: -32603)\nInternal error: The model provider refused the request: Key limit exceeded (total limit): $1.01 of $1.00',
        -32603,
      )
    },
  })
  try {
    await enqueuePendingUserMessage(OWNER, session, agent('wake'))
    await expect(startQueuedTurn(OWNER, session)).rejects.toThrow('Key limit exceeded')
    // Past the quick retries, which would try a requeued message again.
    await new Promise((resolve) => setTimeout(resolve, 2_200))

    expect(runs).toHaveLength(1)
    expect(await listPendingUserMessages(OWNER, session)).toEqual([])
  } finally {
    await clearPendingUserMessages(OWNER, session)
  }
}, 10_000)

test('a queued turn whose agent is out of usage waits for its reset, at most an hour, and a release still starts it', async () => {
  const session = 'usage-reset-session'
  const resetsAt = new Date(Date.now() + 20 * 60_000).toISOString()
  const resets = spyOn(runtimeCatalog, 'usageResetsAt').mockResolvedValue(resetsAt)
  let limited = true

  usageRuntime = 'codex-1'
  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {
      released++
      sessionReleased(OWNER, session)
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (limited)
        throw new OpenAbRpcError(
          '**Internal Error** (code: -32603)\nInternal error\n> You’ve hit your usage limit. Try again at Nov 27th, 2026 11:22 AM.',
          -32603,
        )

      return { status: 'completed' }
    },
  })
  try {
    const event = agent('check run failed')

    await enqueuePendingUserMessage(OWNER, session, event)
    await startQueuedTurn(OWNER, session)
    await new Promise((resolve) => setTimeout(resolve, 50))

    // One try, then the head waits for the reset the runtime reports: no quick retries.
    expect((await listPendingUserMessages(OWNER, session))[0]?.retryAfter).toBe(resetsAt)
    expect(resets).toHaveBeenCalledWith('team', OWNER, 'codex-1', undefined)
    // Neither the quick retries, the refusal's own releases nor the backstop try again.
    await startQueuedTurn(OWNER, session)
    await new Promise((resolve) => setTimeout(resolve, 5_100))
    expect(runs).toHaveLength(1)

    // Moved to another agent: the move's release starts the queue at once.
    limited = false
    sessionReleased(OWNER, session)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(runs).toHaveLength(2)
    expect(await listPendingUserMessages(OWNER, session)).toEqual([])
  } finally {
    resets.mockRestore()
    usageRuntime = undefined
    await clearPendingUserMessages(OWNER, session)
  }
}, 10_000)

test.each([
  "Internal error: You've hit your weekly limit · resets Dec 31, 6am (UTC)",
  "Internal error: Prompt is too long · automatic compaction failed: You've hit your weekly limit",
])('a turn out of usage waits although a message is queued behind it: %s', async (notice) => {
  const session = 'usage-behind-session'
  // The refused turn looks its reset up before it puts its message back.
  const resets = spyOn(runtimeCatalog, 'usageResetsAt').mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5))

    return undefined
  })
  let held = false

  usageRuntime = 'claude-1'
  installQueuedTurnStarter(startQueuedTurn)
  installTurnRunner({
    // Long enough for the refused turn to put its message back and let go of the claim.
    hasActiveAgentRunForSession: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))

      return false
    },
    claimAgentRunForSession: async () => {
      if (held) return null
      held = true

      return () => {
        held = false
        sessionReleased(OWNER, session)
      }
    },
    runAgentForTrigger: async (args) => {
      runs.push(args)
      // The run lets go first, while only the message behind it is in the queue.
      sessionReleased(OWNER, session)
      throw new OpenAbRpcError(`**Internal Error** (code: -32603)\n${notice}`, -32603)
    },
  })
  try {
    const refused = { ...agent('report'), attempts: 2 }
    const behind = human('next')

    await enqueuePendingUserMessage(OWNER, session, refused)
    await enqueuePendingUserMessage(OWNER, session, behind)
    await startQueuedTurn(OWNER, session)
    await new Promise((resolve) => setTimeout(resolve, 300))

    expect(runs).toHaveLength(1)
    expect(launched).toEqual([])
    const [head, next] = await listPendingUserMessages(OWNER, session)

    expect(head).toMatchObject({ id: refused.id, attempts: 3 })
    expect(Date.parse(head?.retryAfter ?? '')).toBeGreaterThan(Date.now())
    expect(next?.id).toBe(behind.id)
  } finally {
    installQueuedTurnStarter(null)
    resets.mockRestore()
    usageRuntime = undefined
    await clearPendingUserMessages(OWNER, session)
  }
})

const usageRefusal = () =>
  new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error\n> You’ve hit your usage limit.',
    -32603,
  )

test.each([
  [2, 5],
  [3, 10],
  [4, 20],
  [5, 40],
  [6, 60],
  [28, 60],
])(
  'out of usage with no known reset, after %i tries it waits %i minutes',
  async (tries, minutes) => {
    const session = 'usage-backoff-session'

    try {
      const usageHold = { unknownTries: tries }
      const refused = { ...agent('report'), attempts: tries, usageHold }

      await requeueTurnQueue(OWNER, session, [], refused, { usage: {} })
      const [head] = await listPendingUserMessages(OWNER, session)
      const wait = Date.parse(head?.retryAfter ?? '') - Date.parse(head?.refusedAt ?? '')

      expect(wait).toBe(minutes * 60_000)
    } finally {
      await clearPendingUserMessages(OWNER, session)
    }
  },
)

test('a message out of usage with no known reset fails after its last try instead of waiting on', async () => {
  const session = 'usage-cap-session'

  installTurnRunner({
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunForSession: async () => () => {},
    runAgentForTrigger: async (args) => {
      runs.push(args)
      throw usageRefusal()
    },
  })
  try {
    await enqueuePendingUserMessage(OWNER, session, {
      ...agent('report'),
      attempts: 30,
      usageHold: { unknownTries: 30 },
    })
    await expect(startQueuedTurn(OWNER, session)).rejects.toThrow('usage limit')

    // The turn is told not to wait, so it records the failure itself.
    expect(runs[0]?.waitsOutUsage).toBeUndefined()
    expect(await listPendingUserMessages(OWNER, session)).toEqual([])
  } finally {
    await clearPendingUserMessages(OWNER, session)
  }
})

test.each([
  ['a known reset just passed and a new one is days away', 40, { until: -1_000 }, 5 * 86_400_000],
  ['one lookup returns no reset', 40, { until: 3 * 86_400_000 }, undefined],
  ['a busy runtime refused it many times before', 30, undefined, undefined],
])(
  'tries made for other reasons are no step to the usage cap: %s',
  async (_, tries, hold, next) => {
    const session = 'usage-other-tries-session'
    const at = (ms: number) => new Date(Date.now() + ms).toISOString()
    const resets = spyOn(runtimeCatalog, 'usageResetsAt').mockImplementation(async () =>
      next === undefined ? undefined : at(next),
    )

    usageRuntime = 'codex-1'
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
      runAgentForTrigger: async (args) => {
        runs.push(args)
        throw usageRefusal()
      },
    })
    try {
      await enqueuePendingUserMessage(OWNER, session, {
        ...agent('report'),
        attempts: tries,
        ...(hold ? { usageHold: { until: at(hold.until) } } : {}),
      })
      // The refusal, and the one after it once the wait is over.
      for (const attempts of [tries + 1, tries + 2]) {
        await startQueuedTurn(OWNER, session)
        const [head] = await listPendingUserMessages(OWNER, session)

        expect(head).toMatchObject({ attempts })
        await clearPendingUserMessages(OWNER, session)
        await enqueuePendingUserMessage(OWNER, session, { ...head!, retryAfter: undefined })
      }
    } finally {
      resets.mockRestore()
      usageRuntime = undefined
      await clearPendingUserMessages(OWNER, session)
    }
  },
)

test('a queued send is sent again until its tries with no reset are spent', () => {
  const resent = (usageHold: NonNullable<PendingUserMessage['usageHold']>) =>
    resentAfter(usageRefusal(), { queued: { ...human('hi'), attempts: 500, usageHold } })

  expect(resent({ unknownTries: 29 })).toBe(true)
  expect(resent({ unknownTries: 30 })).toBe(false)
  expect(resent({ until: new Date(Date.now() - 1_000).toISOString() })).toBe(true)
})

test('a send held for a sign-in waits while the ask is open, and runs as its sender once settled', async () => {
  signInRequest = {
    runtimeId: 'managed-1',
    requesterId: 'teammate',
    requesterName: 'Shant',
    askedUserIds: ['admin'],
    askedName: 'Bryan',
    askedAt: new Date(),
  }
  await queue(human('deploy it', 'teammate'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched).toHaveLength(0)
  expect(await waiting()).toEqual(['deploy it'])
  // The sign-in settles the ask (sign-in-settle) and releases the session.
  signInRequest = null
  await startQueuedTurn(OWNER, SESSION)

  expect(launched.map((item) => item.actorUserId)).toEqual(['teammate'])
  expect(await waiting()).toEqual([])
})

test('an ask older than the queue keeps messages no longer holds them', async () => {
  signInRequest = {
    runtimeId: 'managed-1',
    requesterId: 'teammate',
    requesterName: 'Shant',
    askedUserIds: ['admin'],
    askedName: 'Bryan',
    askedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
  }
  await queue(human('later', 'teammate'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched).toHaveLength(1)
})

test('a conversation moved to another agent is not held by an ask about the old one', async () => {
  signInRequest = {
    runtimeId: 'managed-1',
    requesterId: 'teammate',
    requesterName: 'Shant',
    askedUserIds: ['admin'],
    askedName: 'Bryan',
    askedAt: new Date(),
  }
  conversationRuntime = 'managed-2'
  await queue(human('deploy it', 'teammate'))
  await startQueuedTurn(OWNER, SESSION)

  expect(launched.map((item) => item.actorUserId)).toEqual(['teammate'])
})
