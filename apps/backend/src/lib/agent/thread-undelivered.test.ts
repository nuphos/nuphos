import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { OpenAbRpcError } from '@/lib/claude-code-preview/acp-refusal-notice'
import { OpenAbAcpClient } from '@/lib/claude-code-preview/openab-acp-client'
import { resentAfter } from '@/lib/claude-code-preview/runtime-refusal'
import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useBoxWake } from '@/lib/test/doubles/box-wake'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { startConversationTurn } from './conversation-turn'
import { parseMessageMetadata, systemSender } from './message-metadata'
import {
  buildPendingUserMessage,
  clearPendingUserMessages,
  enqueuePendingUserMessage,
  hasPendingUserMessages,
} from './pending-messages'
import { listPendingUserMessages } from './pending-queue'
import { startQueuedTurn } from './queued-turn'
import { startThreadTurn } from './thread-bridge'
import { installTurnRunner, resetTurnRunner } from './turn-runner'

import type { AgentConversation, AgentCredentialAccess } from './db'
import type { ThreadTurn } from './thread-bridge'
import type { TurnRunner } from './turn-runner'
import type * as dbActual from '@/lib/db'

// Every accepted thread message either runs as a turn of its target or its
// sender hears, once, that it did not. A target that cannot run at all is an
// error before any receipt.

const data: ThreadTurn = {
  userId: 'owner',
  teamId: 'team',
  sessionId: 'source',
  targetSessionId: 'target',
  messageId: 'delivery',
  prompt: 'Handed back: PR is green',
  locale: 'en',
}
const base = {
  userId: 'owner',
  teamId: 'team',
  title: 'Thread',
  firstMessage: 'Original task',
  credentialAccess: { awsRoleIds: [] } as unknown as AgentCredentialAccess,
  agentRuntime: 'claude-code',
  runtimeId: 'runtime',
} as AgentConversation
// The one conversation, if any, that reads as archived.
let archived: string | null = null
let archivedBy = 'user'
let deleted = false
let runtimeError: Error | null = null
let boxResuming = false
let claims = 0
const runs: Parameters<TurnRunner['runAgentForTrigger']>[0][] = []
const kept: string[] = []

useIdentity({
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
useConversationChatRoute({
  resolveConversationChatRuntime: async () => {
    if (runtimeError) throw runtimeError

    return { runtime: 'claude-code' }
  },
})
useBoxWake({ wakeOfflineBox: async () => boxResuming })
// The questions put back on a conversation's open list, and the answers kept waiting.
const reopened: { id: string; body: string }[] = []
const waiting: { requestId: string; cause: string }[] = []

useDb({
  db: (() => ({
    collection: () => ({
      updateOne: async (
        _filter: unknown,
        update: {
          $push?: { inputRequests?: { $each: [] }; waitingAnswers?: never }
          $set?: unknown
        },
      ) => {
        // A release of a claimed answer finds nothing claimed here.
        if (update.$set) return { matchedCount: 0, modifiedCount: 0 }

        reopened.push(...(update.$push?.inputRequests?.$each ?? []))
        if (update.$push?.waitingAnswers) waiting.push(update.$push.waitingAnswers)

        return { matchedCount: 1, modifiedCount: 1 }
      },
    }),
  })) as unknown as typeof dbActual.db,
})
useAgentDb({
  appendConversationMessages: async ({ messages }) => {
    kept.push(...messages.map((message) => message.id))

    return true
  },
  agentMessages: () => ({ findOne: async () => null, find: () => ({ toArray: async () => [] }) }),
  getConversationBySessionId: async (id) =>
    deleted && id === 'target'
      ? null
      : {
          ...base,
          sessionId: id,
          ...(archived === id
            ? {
                archivedAt: new Date(),
                archiveLog: [{ archived: true, at: new Date(), source: archivedBy as 'user' }],
              }
            : {}),
        },
  getConversationWithMessages: async (id) => ({
    conversation: { ...base, sessionId: id },
    messages: [],
  }),
})

/** The sender's notice runs as its own turn, which nothing awaits. */
const settle = () => Bun.sleep(10)
const notices = () => runs.filter((run) => run.sessionId === 'source')
const noticeText = () => JSON.stringify(notices()[0]?.messages.at(-1)?.parts)

function threadMessage(receivedAt = new Date().toISOString()) {
  return {
    ...buildPendingUserMessage({
      renderedText: 'Handed back: PR is green',
      source: 'agent.thread',
      actorUserId: 'owner',
      metadata: {
        version: 1,
        sender: { type: 'agent', id: 'source', displayName: 'Source' },
        source: 'agent.thread',
        sourceSessionId: 'source',
        sentAt: receivedAt,
      },
    }),
    receivedAt,
  }
}

beforeEach(() => {
  archived = null
  archivedBy = 'user'
  deleted = false
  runtimeError = null
  boxResuming = false
  claims = 0
  runs.length = 0
  reopened.length = 0
  waiting.length = 0
  kept.length = 0
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => {
      claims++

      return { mode: 'run', carried: [], release: () => {} }
    },
    claimAgentRunForSession: async () => () => {},
    hasActiveAgentRunForSession: async () => false,
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'completed' }
    },
  })
})
afterEach(async () => {
  resetTurnRunner()
  await clearPendingUserMessages('owner', 'target')
  await clearPendingUserMessages('owner', 'source')
})

for (const [name, error] of [
  [
    'a removed runtime',
    new AppError(404, 'runtime_not_found', 'This agent is no longer available in this workspace.'),
  ],
  [
    'a signed-out runtime',
    new AppError(409, 'runtime_login_required', 'Sign in to Claude Code on the computer.'),
  ],
  [
    'an offline computer',
    new AppError(409, 'runtime_offline', 'The computer running this agent is offline.'),
  ],
] as const) {
  test(`${name} is the sender's error, not a "started" receipt`, async () => {
    runtimeError = error

    await expect(startThreadTurn(data)).rejects.toThrow(
      `The target thread cannot run: ${error.message} Move it to a running agent`,
    )
    expect(claims).toBe(0)
    expect(runs).toHaveLength(0)
  })
}

test('an offline Box is woken and the sender told to resend shortly', async () => {
  runtimeError = new AppError(409, 'runtime_offline', 'The computer running this agent is offline.')
  boxResuming = true

  await expect(startThreadTurn(data)).rejects.toThrow('computer that is resuming')
  expect(claims).toBe(0)
})

test('a started turn that hits a usage limit reports incomplete execution once', async () => {
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (args.sessionId === 'target') throw new Error("You've hit your 5-hour limit.")

      return { status: 'completed' }
    },
  })

  const { status, run } = await startThreadTurn(data)

  expect(status).toBe('started')
  await expect(run).rejects.toThrow("You've hit your 5-hour limit.")
  await settle()
  expect(notices()).toHaveLength(1)
  expect(notices()[0]?.messages.at(-1)?.metadata).toMatchObject({
    source: 'agent.resource',
    resourceUrl: '/teams/team/agent/target',
    sender: { type: 'system', id: 'nuphos' },
  })
  // An attribution the parser rejects renders as the owner's own message.
  expect(parseMessageMetadata(notices()[0]?.messages.at(-1)?.metadata)).toBeDefined()
  expect(noticeText()).toContain("could not finish: You've hit your 5-hour limit.")
  expect(noticeText()).toContain('Handed back: PR is green')
})

test('a sealed failure is named as its target’s in the notice to the sender', async () => {
  const sealed = `e2e1.1.${'A'.repeat(80)}`

  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (args.sessionId === 'target') throw new OpenAbRpcError(`Internal error: ${sealed}`, -32603)

      return { status: 'completed' }
    },
  })

  const { run } = await startThreadTurn(data)

  await expect(run).rejects.toThrow(sealed)
  await settle()
  expect(noticeText()).toContain(`sealed-for:target:${sealed}`)
})

// Every caller of startConversationTurn logs what its run rejects with; only a person can
// sign in again, so that is not an error to page on.
for (const [name, refused] of [
  [
    'whose sign-in the provider refused',
    new OpenAbRpcError('Internal Error', -32603, {
      code: -32603,
      message: 'Internal error: Failed to authenticate. API Error: 401',
    }),
  ],
  [
    'whose runtime is signed out',
    new AppError(409, 'runtime_login_required', 'Sign in to Claude Code on the computer.'),
  ],
] as const) {
  test(`a turn ${name} is logged as a warning`, async () => {
    const warned = spyOn(console, 'warn').mockImplementation(() => {})
    const errored = spyOn(console, 'error').mockImplementation(() => {})

    try {
      installTurnRunner({
        claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
        runAgentForTrigger: async (args) => {
          if (args.sessionId === 'target') throw refused

          return { status: 'completed' }
        },
      })

      const { run } = await startThreadTurn(data)

      await expect(run).rejects.toBe(refused)
      await settle()
      const events = (calls: unknown[][]) =>
        calls
          .map(([line]) => String(line))
          .filter((line) => line.includes('agent.thread.turn_failed'))

      expect(events(errored.mock.calls)).toHaveLength(0)
      expect(events(warned.mock.calls)).toHaveLength(1)
    } finally {
      warned.mockRestore()
      errored.mockRestore()
    }
  })
}

test('a queued message whose turn fails tells its sender', async () => {
  installTurnRunner({
    claimAgentRunForSession: async () => () => {},
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (args.sessionId === 'target') return { status: 'failed' }

      return { status: 'completed' }
    },
  })
  await enqueuePendingUserMessage('owner', 'target', threadMessage())

  await expect(startQueuedTurn('owner', 'target')).rejects.toThrow('Thread run failed')
  await settle()
  expect(notices()).toHaveLength(1)
  expect(noticeText()).toContain('could not finish: Thread run failed')
})

// A computer's tunnel reconnect is a few seconds offline; the queue waits it out.
function offlineUntil(online: () => boolean) {
  installTurnRunner({
    claimAgentRunForSession: async () => () => {},
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      if (args.sessionId === 'target' && !online())
        throw new AppError(409, 'runtime_offline', 'The computer running this agent is offline.')
      runs.push(args)

      return { status: 'completed' }
    },
  })
}

test('a queued message waits out a reconnecting computer, then runs', async () => {
  let online = false

  offlineUntil(() => online)
  await enqueuePendingUserMessage('owner', 'target', threadMessage())

  await startQueuedTurn('owner', 'target')
  await startQueuedTurn('owner', 'target')
  const [waiting] = await listPendingUserMessages('owner', 'target')

  expect(waiting?.offlineSince).toBeString()
  online = true
  await startQueuedTurn('owner', 'target')
  await settle()
  expect(runs.map((run) => run.sessionId)).toEqual(['target'])
  expect(await hasPendingUserMessages('owner', 'target')).toBe(false)
})

test('a computer offline past the grace fails the queued message and tells its sender', async () => {
  offlineUntil(() => false)
  await enqueuePendingUserMessage('owner', 'target', {
    ...threadMessage(),
    offlineSince: new Date(Date.now() - 61_000).toISOString(),
  })

  await expect(startQueuedTurn('owner', 'target')).rejects.toThrow('offline')
  await settle()
  expect(await hasPendingUserMessages('owner', 'target')).toBe(false)
  // The runner was entered, and the host was away, so this is not incomplete work.
  expect(noticeText()).toContain('did not run: The computer running this agent is offline.')
  expect(noticeText()).not.toContain('could not finish')
})

// Codex gives up on the ChatGPT account lookup after 15s; a turn it stops there ran nothing.
const unchecked = () =>
  new OpenAbRpcError('Internal error: workspace routing discovery timed out', -32603)

/** The turn fails as the runtime runs it, having made `text` first. */
function uncheckedUntil(answers: () => boolean, text = '') {
  installTurnRunner({
    claimAgentRunForSession: async () => () => {},
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      if (args.sessionId === 'target' && !answers()) {
        const error = unchecked()

        resentAfter(error, args, { text, reasoning: '', tools: 0 })
        throw error
      }
      runs.push(args)

      return { status: 'completed' }
    },
  })
}

test('a wake whose account lookup fails waits in the queue, then runs', async () => {
  let answers = false

  uncheckedUntil(() => answers)
  await enqueuePendingUserMessage('owner', 'target', threadMessage())

  await startQueuedTurn('owner', 'target')
  const [waiting] = await listPendingUserMessages('owner', 'target')

  expect(waiting?.uncheckedSince).toBeString()
  answers = true
  await startQueuedTurn('owner', 'target')
  await settle()
  expect(runs.map((run) => run.sessionId)).toEqual(['target'])
  expect(await hasPendingUserMessages('owner', 'target')).toBe(false)
  expect(notices()).toHaveLength(0)
})

test('a lookup failing for minutes keeps the wake queued, with a longer gap', async () => {
  uncheckedUntil(() => false)
  await enqueuePendingUserMessage('owner', 'target', {
    ...threadMessage(),
    uncheckedSince: new Date(Date.now() - 10 * 60_000).toISOString(),
  })

  await startQueuedTurn('owner', 'target')
  const [waiting] = await listPendingUserMessages('owner', 'target')

  expect(Date.parse(waiting?.retryAfter ?? '') - Date.now()).toBeGreaterThan(60_000)
  expect(notices()).toHaveLength(0)
})

test('an account lookup still failing past the grace tells the sender', async () => {
  uncheckedUntil(() => false)
  await enqueuePendingUserMessage('owner', 'target', {
    ...threadMessage(),
    uncheckedSince: new Date(Date.now() - 61 * 60_000).toISOString(),
  })

  await expect(startQueuedTurn('owner', 'target')).rejects.toThrow('workspace routing')
  await settle()
  expect(await hasPendingUserMessages('owner', 'target')).toBe(false)
  expect(noticeText()).toContain('reach the model provider')
})

test('after a long lookup wait, an offline computer still gets its own grace', async () => {
  const uncheckedSince = new Date(Date.now() - 10 * 60_000).toISOString()

  offlineUntil(() => false)
  await enqueuePendingUserMessage('owner', 'target', { ...threadMessage(), uncheckedSince })

  await startQueuedTurn('owner', 'target')
  const [waiting] = await listPendingUserMessages('owner', 'target')

  expect(waiting?.offlineSince).toBeString()
  expect(waiting?.uncheckedSince).toBe(uncheckedSince)
  expect(notices()).toHaveLength(0)
})

test('a turn that said something before the lookup failed is not run again', async () => {
  uncheckedUntil(() => false, 'On it.')
  await enqueuePendingUserMessage('owner', 'target', threadMessage())

  await expect(startQueuedTurn('owner', 'target')).rejects.toThrow('workspace routing')
  expect(await hasPendingUserMessages('owner', 'target')).toBe(false)
})

test('an archived sender is still told, and its notice turn restores it', async () => {
  installTurnRunner({
    claimAgentRunForSession: async () => () => {},
    hasActiveAgentRunForSession: async () => false,
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      runs.push(args)
      if (args.sessionId === 'target') return { status: 'failed' }

      return { status: 'completed' }
    },
  })
  await enqueuePendingUserMessage('owner', 'target', threadMessage())
  archived = 'source'
  archivedBy = 'archive_thread'

  await expect(startQueuedTurn('owner', 'target')).rejects.toThrow('Thread run failed')
  await settle()
  expect(notices()).toHaveLength(1)
  // Nuphos's notice runs like any system notice: no trigger tools, no Full Access default.
  expect(notices()[0]?.origin).toBe('trigger')
  expect(noticeText()).toContain('could not finish: Thread run failed')
})

test("a message queued before its thread was archived runs as the thread's turn", async () => {
  await enqueuePendingUserMessage('owner', 'target', threadMessage())
  archived = 'target'

  await startQueuedTurn('owner', 'target')
  await settle()
  expect(await hasPendingUserMessages('owner', 'target')).toBe(false)
  expect(runs.map(({ sessionId, origin }) => ({ sessionId, origin }))).toEqual([
    { sessionId: 'target', origin: 'user' },
  ])
})

test('a message that waited over an hour still runs: a queue has no expiry', async () => {
  await enqueuePendingUserMessage(
    'owner',
    'target',
    threadMessage(new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()),
  )

  await startQueuedTurn('owner', 'target')
  await settle()
  expect(runs.map((run) => run.sessionId)).toEqual(['target'])
})

for (const [name, receivedAt] of [
  ['fresh', () => new Date().toISOString()],
  ['expired', () => new Date(Date.now() - 60 * 60 * 1000).toISOString()],
] as const) {
  test(`a ${name} message queued for a deleted thread tells its sender exactly once`, async () => {
    deleted = true
    await enqueuePendingUserMessage('owner', 'target', threadMessage(receivedAt()))

    await startQueuedTurn('owner', 'target')
    await startQueuedTurn('owner', 'target')
    await settle()
    expect(await hasPendingUserMessages('owner', 'target')).toBe(false)
    expect(runs.map((run) => run.sessionId)).toEqual(['source'])
    expect(runs[0]).toMatchObject({ teamId: 'team', userId: 'owner' })
  })
}

test('a notice that does not run is not reported back', async () => {
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async (args) => {
      runs.push(args)

      return { status: 'failed' }
    },
  })

  // A failed notice is Nuphos's, not an agent's message: nobody is told about it.
  const { run } = await startConversationTurn(
    { ...data, messageId: 'notice' },
    { ...base, sessionId: 'target' },
    'Your message to thread other did not run.',
    'agent.resource',
    systemSender({ kind: 'nuphos' }, 'Nuphos'),
  )

  await expect(run).rejects.toThrow('Thread run failed')
  await settle()
  expect(runs.map((entry) => entry.sessionId)).toEqual(['target'])
})

test('an answer its offline agent never gets waits for it, and the question stays answered', async () => {
  offlineUntil(() => false)
  await enqueuePendingUserMessage('owner', 'target', {
    ...buildPendingUserMessage({
      renderedText: 'Your question (requestId q1) was answered from the Inbox.',
      source: 'agent.resource',
      actorUserId: 'owner',
      metadata: systemSender({ kind: 'nuphos', subkind: 'decision' }, 'Nuphos'),
    }),
    offlineSince: new Date(Date.now() - 61_000).toISOString(),
    answers: {
      id: 'q1',
      category: 'preference',
      question: 'Which regions?',
      status: 'open',
      askedAt: new Date(),
    },
  })

  await expect(startQueuedTurn('owner', 'target')).rejects.toThrow('offline')
  expect(reopened).toHaveLength(0)
  expect(waiting).toMatchObject([{ requestId: 'q1', cause: 'offline' }])
  // Nuphos's own notice has no sender to tell.
  await settle()
  expect(notices()).toHaveLength(0)
})

test('an answer that can never run reopens the question with one plain line', async () => {
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async () => {
      throw new Error('Internal error: something broke\nwhile reading the answer')
    },
  })

  const { run } = await startConversationTurn(
    {
      ...data,
      messageId: 'answer',
      answers: {
        id: 'q2',
        category: 'preference',
        question: 'Which regions?',
        // A second failed answer replaces the first one's line.
        body: '> Your earlier answer did not run: Sign in first.\n\nPick one.',
        status: 'open',
        askedAt: new Date(),
      },
    },
    { ...base, sessionId: 'target' },
    'Your question (requestId q2) was answered from the Inbox.',
    'agent.resource',
    systemSender({ kind: 'nuphos', subkind: 'decision' }, 'Nuphos'),
  )

  await expect(run).rejects.toThrow('something broke')
  expect(waiting).toHaveLength(0)
  expect(reopened).toHaveLength(1)
  expect(reopened[0]?.body).toBe(
    '> Your earlier answer did not run: Internal error: something broke while reading the answer\n\nPick one.',
  )
})

test('a notice whose stream closed before its prompt was sent waits for the computer', async () => {
  // A computer's stream, which refuses a send once it is closed.
  const listeners = new Map<string, ((event: object) => void)[]>()
  let open = true
  const emit = (type: string) => {
    for (const listener of listeners.get(type) ?? []) listener({})
  }
  const client = await OpenAbAcpClient.connect({
    url: 'wss://runtime.example/acp',
    authKey: 'transport-key',
    socketFactory: (_url, protocols) => {
      queueMicrotask(() => {
        emit('open')
      })

      return {
        protocol: protocols.at(-1) ?? '',
        readyState: 1,
        addEventListener: (type: string, listener: (event: object) => void) => {
          listeners.set(type, [...(listeners.get(type) ?? []), listener])
        },
        removeEventListener: () => {},
        send: () => {
          if (!open) throw new Error('Local runtime stream is not open')
        },
        close: () => {},
      }
    },
  })

  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async () => {
      // The computer drops after the turn took its connection.
      open = false
      emit('close')
      await client.prompt('session', 'notice', () => {})

      return { status: 'completed' }
    },
  })

  const { run } = await startConversationTurn(
    {
      userId: 'owner',
      teamId: 'team',
      targetSessionId: 'target',
      messageId: 'notice',
      locale: 'en',
    },
    { ...base, sessionId: 'target' },
    'Delegated Task finished without a recorded report_task report.',
    'agent.resource',
    systemSender({ kind: 'nuphos' }, 'Nuphos', '/teams/team/agent/source'),
  )

  await run

  const [waits] = await listPendingUserMessages('owner', 'target')

  expect(waits?.id).toBe('notice')
  expect(waits?.offlineSince).toBeDefined()
})

const notice = (id: string, sender: Parameters<typeof systemSender>[0]) => ({
  ...buildPendingUserMessage({
    renderedText: 'A notice',
    source: 'agent.resource',
    actorUserId: 'owner',
    metadata: systemSender(sender, 'Nuphos'),
  }),
  id,
})

test('a waiting server notice leaves a conversation a person archived at rest', async () => {
  archived = 'target'
  await enqueuePendingUserMessage('owner', 'target', notice('unreported', { kind: 'nuphos' }))
  await enqueuePendingUserMessage(
    'owner',
    'target',
    notice('reminder', { kind: 'nuphos', subkind: 'thread-reminder:source:woke' }),
  )

  await startQueuedTurn('owner', 'target')

  expect(runs).toHaveLength(0)
  expect(kept).toEqual(['unreported', 'reminder'])
  expect(await hasPendingUserMessages('owner', 'target')).toBeFalse()
})

for (const [name, message] of [
  ['a person’s card answer', notice('answer', { kind: 'nuphos', subkind: 'decision' })],
  ['a Trigger run', notice('fire', { kind: 'trigger', triggerId: 'trigger' })],
  ['an agent’s message', threadMessage()],
] as const) {
  test(`${name} still runs in an archived conversation`, async () => {
    archived = 'target'
    await enqueuePendingUserMessage('owner', 'target', notice('unreported', { kind: 'nuphos' }))
    await enqueuePendingUserMessage('owner', 'target', message)

    await startQueuedTurn('owner', 'target')

    expect(runs).toHaveLength(1)
    expect(kept).toHaveLength(0)
  })
}

test('a waiting server notice still runs in a conversation an agent archived', async () => {
  archived = 'target'
  archivedBy = 'archive_thread'
  await enqueuePendingUserMessage('owner', 'target', notice('unreported', { kind: 'nuphos' }))

  await startQueuedTurn('owner', 'target')

  expect(runs).toHaveLength(1)
  expect(kept).toHaveLength(0)
})
