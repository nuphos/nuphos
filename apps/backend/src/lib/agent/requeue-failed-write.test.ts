// A turn that could not run puts its messages back on the session queue. When that
// Redis write fails, nobody may be told they wait there.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'
import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import { refusal } from '@/lib/claude-code-preview/runtime-refusal'
import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useBoxWake } from '@/lib/test/doubles/box-wake'
import { useDb } from '@/lib/test/doubles/db'
import { useRedis } from '@/lib/test/doubles/redis'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { previewHandOff } from '@/routes/agent/chat-preview-lost'
import { requeueUnsent } from '@/routes/agent/chat-preview-run'
import { awaitQueuedTurn } from '@/routes/agent/run-registry'

import { NEVER_DELIVERED } from './lost-turn'
import { buildPendingUserMessage } from './pending-messages'
import { takeTurnQueue } from './pending-queue'
import { startQueuedTurn } from './queued-turn'
import { requeueTurnQueue } from './session-released'
import { installTurnRunner, resetTurnRunner } from './turn-runner'
import { noteLostTurn, settleLostTurn } from './undelivered-send'

import type { LostPrompt } from './lost-turn'
import type { TeamSession } from '@/lib/claude-code-preview/team-openab-runtime'

const message = (text: string) => ({
  ...buildPendingUserMessage({ renderedText: text, source: 'app' }),
  chat: {
    streamId: text,
    message: { id: `${text}-stored`, role: 'user' as const, parts: [{ type: 'text', text }] },
  } as never,
})
const turn = { userId: 'owner', teamId: 'team', sessionId: 'lost-write', endpoint: {} as never }
const { enabled } = config.redis
let queue: string[] = []
let kept: string[] = []
let failures: string[] = []
const stored: { messageId: string; role: string; index: number }[] = []
const store = (messageId: string, role: string) =>
  stored.push({ messageId, role, index: stored.length })
let detached = false
let overLimit = false
let withdrawn: string[] = []
// One removal of this message gets no reply.
let unanswered = ''
const textOf = (raw: string) => (JSON.parse(raw) as { renderedText: string }).renderedText

// Turn admission looks the conversation up; none here means no move is running.
useDb({ db: (() => ({ collection: () => ({ findOne: async () => null }) })) as never })
useBoxWake({
  wakeOfflineBox: async () => {
    if (overLimit) throw new AppError(409, 'box_vcpu_limit', 'Your plan has no vCPU left.')

    return false
  },
})
useSessionExecutionState({
  conversationExecutionState: async () =>
    detached
      ? { state: 'disconnected' }
      : { schemaVersion: 2, state: 'idle', actions: { send: true } },
})
useAgentDb({
  agentMessages: () => ({
    findOne: async (query: { messageId?: string; role?: string; index?: { $gt: number } }) =>
      stored.find((entry) =>
        query.messageId
          ? entry.messageId === query.messageId
          : entry.role === query.role && entry.index > query.index!.$gt,
      ) ?? null,
    find: () => ({ toArray: async () => [] }),
  }),
  getConversationBySessionId: async () => ({
    sessionId: 'lost-write',
    userId: 'owner',
    teamId: 'team',
    claudeCodePreview: {} as never,
  }),
  getConversationWithMessages: async () => ({ conversation: {}, messages: [] }) as never,
  conversationStoppedSince: async () => false,
  appendConversationMessages: (async (args: {
    messages: { id: string; role: string; parts: { text: string; message?: string }[] }[]
  }) => {
    const added = args.messages.filter((entry) => !stored.some((s) => s.messageId === entry.id))

    for (const entry of added) store(entry.id, entry.role)
    kept.push(...added.map((entry) => entry.parts[0]!.text))
    failures.push(...added.flatMap((entry) => entry.parts[0]!.message ?? []))
  }) as never,
})
// Scripts get no reply; reads and removals do.
useRedis({
  redisEnabled: () => true,
  withRedis: (async (op: (client: unknown) => Promise<unknown>) =>
    op({
      eval: async () => null,
      set: async () => 'OK',
      hmget: async () => [null, null, null, null],
      lrange: async () => [...queue],
      lpos: async (_key: string, raw: string) => queue.indexOf(raw),
      lrem: async (_key: string, _count: number, raw: string) => {
        if (!queue.includes(raw)) return (withdrawn.push(textOf(raw)), 0)
        if (textOf(raw) === unanswered) {
          unanswered = ''
          throw new Error('no reply')
        }
        queue.splice(queue.indexOf(raw), 1)

        return 1
      },
    }).catch(() => null)) as never,
})

const wait = (text: string) =>
  queue.push(
    JSON.stringify(
      buildPendingUserMessage({ renderedText: text, source: 'mcp', actorUserId: 'owner' }),
    ),
  )

/** What a turn really carries: taken from the queue, never an app send with its own input. */
async function carry(text: string) {
  wait(text)

  return takeTurnQueue('owner', 'lost-write', 'owner')
}

const notKept = 'The message above was not sent: it could not be kept waiting.'

beforeEach(() => {
  config.redis.enabled = true
  queue = []
  kept = []
  failures = []
  stored.length = 0
  withdrawn = []
  unanswered = ''
  detached = false
  overLimit = false
})
afterEach(() => {
  config.redis.enabled = enabled
  resetTurnRunner()
})

describe('a failed write while putting messages back', () => {
  test('a refused head is not reported as put back, and is withdrawn', async () => {
    await expect(
      requeueTurnQueue('owner', 'lost-write', await carry('b'), message('a')),
    ).rejects.toThrow('could not be kept')
    expect(withdrawn).toEqual(['a', 'b'])
  })

  test('messages behind no head are not reported as put back', async () => {
    await expect(requeueTurnQueue('owner', 'lost-write', await carry('a'))).rejects.toThrow(
      'could not be kept',
    )
  })

  test('a direct send gets its refusal, and what it carried is kept and said', async () => {
    const queued = message('a')

    expect(await requeueUnsent({ ...turn, queued, direct: true }, await carry('b'), [])).toBe(false)
    expect(kept).toEqual(['b', undefined as never])
  })

  test('a send that never left the queue still waits there, and the rest is said', async () => {
    const queued = message('a')

    expect(await requeueUnsent({ ...turn, queued }, await carry('b'), [])).toBe(true)
    expect(kept).toEqual(['b', undefined as never])
    expect(withdrawn).toEqual(['b'])
  })

  test('a channel message still waiting for its turn says what else it could not keep', async () => {
    const wait = (text: string) =>
      buildPendingUserMessage({ renderedText: text, source: 'slack', actorUserId: 'owner' })
    const [own, other] = [wait('mine'), wait('theirs')]

    queue.push(JSON.stringify(own), JSON.stringify(other))
    unanswered = 'mine'
    const result = await awaitQueuedTurn(
      { userId: 'owner', sessionId: 'lost-write', messageId: own.id },
      { pollMs: 1, timeoutMs: 1_000 },
    )

    expect(result.mode).toBe('run')
    expect(kept).toEqual(['theirs', notKept])
    if (result.mode === 'run') result.release()
  })

  test.each([
    ['is refused', false],
    ['finds its runtime gone', true],
  ])('a queued MCP prompt whose turn %s is kept and said', async (_how, gone) => {
    detached = gone
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
      runAgentForTrigger: async () => {
        throw refusal('busy')
      },
    })
    wait('a')

    await expect(startQueuedTurn('owner', 'lost-write')).rejects.toThrow('could not be kept')
    // The prompt, then the failed turn nuphos_check reads.
    expect(kept).toEqual(['a', undefined as never])
  })

  test('a queued MCP prompt whose runtime stays gone past the grace is kept, with why', async () => {
    detached = true
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
    })
    wait('a')
    queue = [JSON.stringify({ ...JSON.parse(queue[0]!), offlineSince: new Date(0).toISOString() })]

    await startQueuedTurn('owner', 'lost-write')

    expect(queue).toEqual([])
    // The prompt, then the failed turn nuphos_check reads.
    expect(kept).toEqual(['a', undefined as never])
    expect(failures).toEqual([
      'This request was not sent: the computer running this agent did not reconnect. Send it again.',
    ])
  })

  test('a queued MCP prompt whose Box the plan will not start is kept, with why', async () => {
    overLimit = true
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
    })
    wait('a')

    await startQueuedTurn('owner', 'lost-write')

    expect(failures).toEqual([
      'This request was not sent: Your plan has no vCPU left. Send it again.',
    ])
  })

  test('a queued MCP prompt whose turn fails before it is stored is kept, with why', async () => {
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
      runAgentForTrigger: async () => {
        throw new AppError(409, 'runtime_unavailable', 'This runtime was removed.')
      },
    })
    wait('a')

    await expect(startQueuedTurn('owner', 'lost-write')).rejects.toThrow('was removed')
    expect(kept).toEqual(['a', undefined as never])
    expect(failures).toEqual([
      'This request was not sent: This runtime was removed. Send it again.',
    ])
  })

  test.each([
    ['only the failed turn', false, ['This request was not sent: Cannot connect. Send it again.']],
    ['nothing', true, []],
  ])('a stored MCP prompt whose host stays away gets %s', async (_what, recorded, said) => {
    installTurnRunner({
      hasActiveAgentRunForSession: async () => false,
      claimAgentRunForSession: async () => () => {},
      runAgentForTrigger: async ({ messages }) => {
        store(messages.at(-1)!.id, 'user')
        if (recorded) store('interrupted-reply', 'assistant')
        throw new AppError(409, 'runtime_offline', 'Cannot connect.')
      },
    })
    wait('a')
    queue = [JSON.stringify({ ...JSON.parse(queue[0]!), offlineSince: new Date(0).toISOString() })]

    await expect(startQueuedTurn('owner', 'lost-write')).rejects.toThrow('Cannot connect')
    expect(failures).toEqual(said)
  })

  test('a thread turn the agent never received is said when it cannot wait again', async () => {
    const messages = [buildPendingUserMessage({ renderedText: 'a', source: 'agent.thread' })]
    const told = await settleLostTurn(
      { userId: 'owner', teamId: 'team', targetSessionId: 'lost-write' },
      messages,
      { reason: NEVER_DELIVERED, ranTools: false },
    )

    expect(told.map((entry) => entry.renderedText)).toEqual(['a'])
    expect(kept).toEqual(['a', notKept])
  })

  test('a send the agent never received that cannot wait again is said once', async () => {
    const send = message('a')
    let lost: LostPrompt | undefined

    queue.push(JSON.stringify(send))
    const handOff = previewHandOff(
      {
        ...turn,
        queued: send,
        onPromptLost: (prompt: LostPrompt) => {
          lost = prompt
        },
      } as never,
      { current: () => ({ abortController: new AbortController() }) } as never,
    )

    await handOff.lost([], async () => {})
    sessionsByConversation.set('team:lost-write', {
      openabSessionId: 'sess-1',
      reattached: Promise.resolve(true),
      client: { reclaimPrompt: async () => true },
    } as unknown as TeamSession)
    try {
      await noteLostTurn({ userId: 'owner', teamId: 'team', targetSessionId: 'lost-write', lost })
    } finally {
      sessionsByConversation.delete('team:lost-write')
    }

    expect(kept).toEqual(['a', 'This message was not sent: it could not be kept waiting.'])
  })
})
