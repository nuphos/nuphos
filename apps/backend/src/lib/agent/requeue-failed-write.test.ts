// A turn that could not run puts its messages back on the session queue. When that
// Redis write fails, nobody may be told they wait there.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRedis } from '@/lib/test/doubles/redis'
import { requeueUnsent } from '@/routes/agent/chat-preview-run'

import { buildPendingUserMessage } from './pending-messages'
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
let stored: string[] = []
let withdrawn: string[] = []

useAgentDb({
  getConversationBySessionId: async () => ({ teamId: 'team' }) as never,
  appendConversationMessages: (async (args: { messages: { id: string }[] }) => {
    stored.push(args.messages[0]!.id)
  }) as never,
})
// Writes get no reply; reads and removals do.
useRedis({
  redisEnabled: () => true,
  withRedis: (async (op: (client: unknown) => Promise<unknown>) =>
    op({
      eval: async () => null,
      lrange: async () => [],
      lrem: async (_key: string, _count: number, raw: string) => {
        withdrawn.push((JSON.parse(raw) as { renderedText: string }).renderedText)

        return 0
      },
    }).catch(() => null)) as never,
})

beforeEach(() => {
  config.redis.enabled = true
  stored = []
  withdrawn = []
})
afterEach(() => {
  config.redis.enabled = enabled
})

describe('a failed write while putting messages back', () => {
  test('a refused head is not reported as put back, and is withdrawn', async () => {
    await expect(
      requeueTurnQueue('owner', 'lost-write', [message('b')], message('a')),
    ).rejects.toThrow('could not be kept')
    expect(withdrawn).toEqual(['a', 'b'])
  })

  test('messages behind no head are not reported as put back', async () => {
    await expect(requeueTurnQueue('owner', 'lost-write', [message('a')])).rejects.toThrow(
      'could not be kept',
    )
  })

  test('a direct send gets its refusal, and what it carried is reported', async () => {
    const queued = message('a')

    expect(await requeueUnsent({ ...turn, queued, direct: true }, [message('b')], [])).toBe(false)
    expect(stored).toEqual(['b-stored'])
  })

  test('a send that never left the queue still waits there, and the rest is reported', async () => {
    const queued = message('a')

    expect(await requeueUnsent({ ...turn, queued }, [message('b')], [])).toBe(true)
    expect(stored).toEqual(['b-stored'])
    expect(withdrawn).toEqual(['b'])
  })
})
