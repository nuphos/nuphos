import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { usePushNotify } from '@/lib/test/doubles/push-notify'
import { useSlackApi } from '@/lib/test/doubles/slack-api'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import type * as dbActual from '@/lib/db'

let memory = portabilityDb()
const nudges: { body?: string }[] = []
const posted: unknown[] = []
// Fictional.
const BODY = 'abcDEF123456'.repeat(3)
const KEY = `ghp_${BODY}`
const MESSAGE = `use ${KEY} to deploy`
// The second shape only the preset recognizes.
const SHAPES = [
  ['github-token', KEY],
  ['npm', `npm_${BODY}`],
]

// The shared fixture writes no batches and matches no whole array, as the owner's chat is found.
const collection = (name: string) => {
  const rows = memory.collection(name)

  return {
    ...rows,
    bulkWrite: async () => ({}),
    find: (query: Record<string, unknown>) =>
      query.agentSessionIds
        ? { toArray: async () => [{ sessionId: 'chat', userId: 'owner' }] }
        : rows.find(query),
  }
}

useDb({ db: (() => ({ collection })) as unknown as typeof dbActual.db })
usePushNotify({
  notifyNudge: (_users, push) => {
    nudges.push(push)
  },
})
useSlackApi({
  postSlackMessage: async (args: unknown) => {
    posted.push(args)

    return { ok: true, ts: '1.1' }
  },
})

const { upsertConversationShell } = await import('./db/conversations')
const { syncConversationTranscript } = await import('./db/transcript')
const { agentConversations } = await import('./db/shared')
const { askInChannel } = await import('@/lib/claude-code-preview/preview-tools/decision-requests')
const { postNuphosInteropMessage } = await import('@/routes/slack/nuphos-interop')

beforeEach(() => {
  memory = portabilityDb()
  nudges.length = 0
  posted.length = 0
})

const stored = async (sessionId: string) =>
  JSON.stringify(await agentConversations().findOne({ sessionId }))

const conversation = {
  sessionId: 's',
  userId: 'owner',
  teamId: '64b5f1c2e4b0a1d2c3e4f5a6',
  firstMessage: MESSAGE,
  locale: 'en',
  agentRuntime: 'claude-code' as const,
}

test.each(SHAPES)(
  'a new conversation stores its first message and title like the transcript (%s)',
  async (kind, value) => {
    await upsertConversationShell({ ...conversation, firstMessage: `use ${value}`, title: '' })
    expect(await stored('s')).toContain(`[REDACTED:${kind}]`)
    expect(await stored('s')).not.toContain(value)
  },
)

test.each(SHAPES)(
  'a synced transcript stores its first message and title the same way (%s)',
  async (_kind, value) => {
    const text = `use ${value}`
    const messages = [{ id: 'm', role: 'user' as const, parts: [{ type: 'text', text }] }]

    for (const title of ['', text]) {
      await syncConversationTranscript({ ...conversation, firstMessage: text, title, messages })
      expect(await stored('s')).not.toContain(value)
    }
  },
)

test("a Bot's question notification uses the transcript text", async () => {
  await askInChannel(
    { sessionId: 'bot', userId: 'owner', teamId: 'team' } as never,
    'approval',
    `Rotate ${KEY}?`,
  )
  expect(nudges.map((push) => push.body)).toEqual(['Rotate REDACTED:github-token?'])
})

test('an interop message uses the transcript text', async () => {
  await postNuphosInteropMessage({
    token: 'xoxb-1',
    channel: 'C1',
    threadTs: '1.0',
    displayName: 'A',
    question: MESSAGE,
  })
  expect(posted).toHaveLength(1)
  expect(JSON.stringify(posted)).not.toContain(KEY)
})
