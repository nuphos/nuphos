// A turn that could not run puts its messages back on the session queue. When that
// Redis write fails, nobody may be told they wait there.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useRedis } from '@/lib/test/doubles/redis'
import { requeueUnsent } from '@/routes/agent/chat-preview-run'
import { awaitQueuedTurn } from '@/routes/agent/run-registry'

import { buildPendingUserMessage } from './pending-messages'
import { takeTurnQueue } from './pending-queue'
import { requeueTurnQueue } from './session-released'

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
let withdrawn: string[] = []
// One removal of this message gets no reply.
let unanswered = ''
const textOf = (raw: string) => (JSON.parse(raw) as { renderedText: string }).renderedText

// Turn admission looks the conversation up; none here means no move is running.
useDb({ db: (() => ({ collection: () => ({ findOne: async () => null }) })) as never })
useAgentDb({
  getConversationBySessionId: async () => ({ teamId: 'team' }),
  appendConversationMessages: (async (args: { messages: { parts: { text: string }[] }[] }) => {
    kept.push(...args.messages.map((entry) => entry.parts[0]!.text))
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

/** What a turn really carries: taken from the queue, never an app send with its own input. */
async function carry(text: string) {
  queue.push(
    JSON.stringify(
      buildPendingUserMessage({ renderedText: text, source: 'mcp', actorUserId: 'owner' }),
    ),
  )

  return takeTurnQueue('owner', 'lost-write', 'owner')
}

const notKept = 'The message above was not sent: it could not be kept waiting.'

beforeEach(() => {
  config.redis.enabled = true
  queue = []
  kept = []
  withdrawn = []
  unanswered = ''
})
afterEach(() => {
  config.redis.enabled = enabled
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

    expect(
      await requeueUnsent({ ...turn, queued, direct: true }, await carry('b'), []),
    ).toBe(false)
    expect(kept).toEqual(['b', notKept])
  })

  test('a send that never left the queue still waits there, and the rest is said', async () => {
    const queued = message('a')

    expect(await requeueUnsent({ ...turn, queued }, await carry('b'), [])).toBe(true)
    expect(kept).toEqual(['b', notKept])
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
})
