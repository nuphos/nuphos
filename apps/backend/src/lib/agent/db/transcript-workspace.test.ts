import { expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

import { syncConversationTranscriptUnlocked } from './transcript'

const updates: { $setOnInsert?: Record<string, unknown>; $set?: Record<string, unknown> }[] = []

useDb({
  db: () => ({
    collection: () => ({
      updateOne: (
        _filter: unknown,
        update: { $setOnInsert?: Record<string, unknown>; $set?: Record<string, unknown> },
      ) => {
        updates.push(update)

        return Promise.resolve({ upsertedCount: updates.length === 1 ? 1 : 0, matchedCount: 1 })
      },
      deleteMany: () => Promise.resolve({ deletedCount: 0 }),
      find: () => ({ toArray: () => Promise.resolve([]) }),
      bulkWrite: () => Promise.resolve({}),
    }),
  }),
})

test('syncConversationTranscript forwards workspace to upsertConversationShell on insert', async () => {
  const workspace = { kind: 'folder' as const, path: '/Users/dev/project', runtimeId: 'local-1' }

  const result = await syncConversationTranscriptUnlocked({
    sessionId: 'fork-ws-1',
    userId: 'owner',
    teamId: 'team-1',
    title: 'Forked task',
    firstMessage: 'hello',
    messages: [],
    agentRuntime: 'claude-code',
    runtimeId: 'local-1',
    runtimeLabel: 'My Mac',
    workspace,
  })

  expect(result).toEqual({ isNew: true })
  expect(updates[0]?.$setOnInsert?.workspace).toEqual(workspace)
})
