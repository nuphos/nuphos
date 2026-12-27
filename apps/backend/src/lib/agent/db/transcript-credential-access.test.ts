// What a conversation's stored credential selection is after each write. One asked for by an
// agent is only a start: it must not replace what the person has chosen since.
import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { persistAcceptedConversationTurn } from '@/routes/agent/transcript'

import { appendTranscriptMessages, syncConversationTranscript } from './transcript'

import type { AgentCredentialAccess } from './shared'

type Fields = Record<string, unknown>

// The stored conversation; null before the write that creates it.
let stored: Fields | null

const conversations = {
  updateOne: (
    _filter: unknown,
    update: { $setOnInsert?: Fields; $set?: Fields },
    options?: { upsert?: boolean },
  ) => {
    const matched = stored !== null

    if (!matched && !options?.upsert) return Promise.resolve({ matchedCount: 0, upsertedCount: 0 })
    stored = { ...stored, ...(matched ? {} : update.$setOnInsert), ...update.$set }

    return Promise.resolve({ matchedCount: Number(matched), upsertedCount: Number(!matched) })
  },
  findOne: () => Promise.resolve(stored),
}
const messages = {
  updateOne: () => Promise.resolve({ matchedCount: 1, upsertedCount: 0 }),
  deleteMany: () => Promise.resolve({ deletedCount: 0 }),
  find: () => ({ toArray: () => Promise.resolve([]) }),
  findOne: () => Promise.resolve(null),
  countDocuments: () => Promise.resolve(0),
  bulkWrite: () => Promise.resolve({}),
}

useDb({
  db: () => ({
    collection: (name: string) => (name === 'agent_conversations' ? conversations : messages),
  }),
})

beforeEach(() => {
  stored = null
})

const selection = (githubInstallationIds: string[]) =>
  ({
    githubInstallationIds,
    updatedAt: new Date(0),
    updatedBy: 'owner',
  }) as AgentCredentialAccess
const chosen = selection(['1', '2'])
const narrower = selection([])

type Selections = {
  credentialAccess?: AgentCredentialAccess
  initialCredentialAccess?: AgentCredentialAccess
}

const conversation = {
  sessionId: 'c1',
  userId: 'owner',
  teamId: 'team-1',
  firstMessage: 'hello',
  agentRuntime: 'claude-code' as const,
}
const chat = ({ credentialAccess, ...rest }: Selections) =>
  persistAcceptedConversationTurn({
    ...conversation,
    ...rest,
    credentialAccess,
    locale: 'en',
    messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
  })
const writers: [string, (selections: Selections) => Promise<unknown>][] = [
  ['a first chat message', chat],
  [
    'an import',
    (selections) =>
      syncConversationTranscript({ ...conversation, ...selections, title: 'Task', messages: [] }),
  ],
  [
    'an appended turn',
    (selections) =>
      appendTranscriptMessages({ ...conversation, ...selections, title: 'Task', messages: [] }),
  ],
]

test.each(writers)(
  '%s gives a new conversation the selection an agent asks for',
  async (_n, write) => {
    await write({ initialCredentialAccess: narrower })

    expect(stored?.credentialAccess).toEqual(narrower)
  },
)

test.each(writers)('%s from an agent keeps the selection a conversation has', async (_n, write) => {
  stored = { sessionId: 'c1', credentialAccess: chosen }
  await write({ initialCredentialAccess: narrower })

  expect(stored.credentialAccess).toEqual(chosen)
})

test('a first message an agent sent is launched from the queue without its selection', async () => {
  await chat({ initialCredentialAccess: narrower })
  // Its person changes the selection while the message waits. The queue item has none.
  stored = { ...stored, credentialAccess: chosen }
  await chat({})

  expect(stored.credentialAccess).toEqual(chosen)
})

test.each(writers)('%s stores the selection its person sends every time', async (_n, write) => {
  await write({ credentialAccess: narrower })
  await write({ credentialAccess: chosen })

  expect(stored?.credentialAccess).toEqual(chosen)
})
