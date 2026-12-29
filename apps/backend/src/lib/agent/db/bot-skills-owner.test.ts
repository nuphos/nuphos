import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

import { botWithSkillsFor } from './bot-skills-owner'

import type * as dbActual from '@/lib/db'

type Doc = Record<string, unknown>

let docs: Doc[] = []

useDb({
  db: (() => ({
    collection: () => ({
      findOne: async (filter: Doc) =>
        docs.find((doc) =>
          Object.entries(filter).every(([key, want]) =>
            want !== null && typeof want === 'object'
              ? doc[key] !== (want as { $ne: unknown }).$ne
              : doc[key] === want,
          ),
        ) ?? null,
    }),
  })) as unknown as typeof dbActual.db,
})

const U = 'alice'
const T = 'team-1'

beforeEach(() => {
  docs = [
    { sessionId: 'bot', userId: U, teamId: T, avatar: '' },
    { sessionId: 'other-bot', userId: U, teamId: T, avatar: '' },
    { sessionId: 'task', userId: U, teamId: T, parentSessionId: 'bot' },
    { sessionId: 'subtask', userId: U, teamId: T, parentSessionId: 'task' },
    { sessionId: 'plain', userId: U, teamId: T },
    { sessionId: 'nested-bot', userId: U, teamId: T, avatar: '', parentSessionId: 'bot' },
    { sessionId: 'chat', userId: U, teamId: T, kind: 'channel', avatar: '' },
    { sessionId: 'in-chat', userId: U, teamId: T, parentSessionId: 'chat' },
    { sessionId: 'no-team', userId: U, avatar: '' },
    { sessionId: 'bobs', userId: 'bob', teamId: T, parentSessionId: 'bot' },
    { sessionId: 'elsewhere', userId: U, teamId: 'team-2', parentSessionId: 'bot' },
  ]
})

test.each([
  ['a Bot', 'bot', 'bot'],
  ['a Task the Bot opened', 'task', 'bot'],
  ['a Task opened by a Task', 'subtask', null],
  ['an ordinary conversation', 'plain', null],
  ['a Bot under another Bot', 'nested-bot', 'nested-bot'],
  ['a chat', 'chat', null],
  ['a Task under a chat', 'in-chat', null],
  ['a Bot without a team', 'no-team', null],
  ['a conversation that is gone', 'gone', null],
])('%s: %s loads the skills of %p', async (_what, sessionId, bot) => {
  expect(await botWithSkillsFor(sessionId, U, T)).toBe(bot)
})

test('a Task somebody else owns has none, whoever asks', async () => {
  expect(await botWithSkillsFor('bobs', 'bob', T)).toBeNull()
  expect(await botWithSkillsFor('bobs', U, T)).toBeNull()
})

test('a Task in another team has none, whichever team is asked', async () => {
  expect(await botWithSkillsFor('elsewhere', U, 'team-2')).toBeNull()
  expect(await botWithSkillsFor('elsewhere', U, T)).toBeNull()
})

test('a moved Task follows its new parent', async () => {
  const task = docs.find((doc) => doc.sessionId === 'task')!

  task.parentSessionId = 'other-bot'
  expect(await botWithSkillsFor('task', U, T)).toBe('other-bot')
  task.parentSessionId = 'plain'
  expect(await botWithSkillsFor('task', U, T)).toBeNull()
})
