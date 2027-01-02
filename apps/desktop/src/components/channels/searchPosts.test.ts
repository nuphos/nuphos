import assert from 'node:assert/strict'
import { test } from 'node:test'

import { searchablePosts, searchPosts } from './searchPosts.ts'

import type { AgentPersistedMessage } from '../../api/agent-types'

const post = (
  id: string,
  text: string,
  sender: object = {},
  source = 'nuphos',
): AgentPersistedMessage => ({
  id,
  role: 'user',
  createdAt: '2026-01-01T00:00:00.000Z',
  parts: [{ type: 'text', text }],
  metadata: {
    version: 1,
    source,
    sender: { type: 'user', id: 'mate', displayName: 'Avery Stone', ...sender },
    sentAt: '2026-01-02T00:00:00.000Z',
  },
})
const find = (messages: AgentPersistedMessage[], query: string) =>
  searchPosts(searchablePosts(messages), query)
const ids = (messages: AgentPersistedMessage[], query: string) =>
  find(messages, query).map((hit) => hit.id)

test('people and Bots are found in any case, the newest first', () => {
  const posts = [
    post('a', 'The **Invoice** is late'),
    post('b', 'Nothing here'),
    post('c', 'Sent the invoice', { type: 'agent', id: 'bot', displayName: 'Ada' }, 'agent.thread'),
  ]

  assert.deepEqual(ids(posts, 'invoice'), ['c', 'a'])
  assert.deepEqual(find(posts, 'invoice is')[0], {
    id: 'a',
    author: 'Avery Stone',
    at: Date.parse('2026-01-02T00:00:00.000Z'),
    excerpt: 'The Invoice is late',
  })
})

test('words in a code block are found too', () => {
  assert.deepEqual(ids([post('a', 'Run this:\n```\nbun run deploy\n```')], 'run deploy'), ['a'])
})

test('a notice, a record of the chat and a post without words are not searched', () => {
  const posts = [
    post('notice', 'invoice', { type: 'system', id: 'nuphos' }, 'agent.resource'),
    post('record', 'invoice', { type: 'user', id: 'nuphos:decision' }),
    { ...post('file', ''), parts: [{ type: 'file', filename: 'invoice.pdf' }] },
  ]

  assert.deepEqual(ids(posts as AgentPersistedMessage[], 'invoice'), [])
})

test('a post this device could not open is not searched: its text only says why', () => {
  const sealed = {
    ...post('sealed', 'This device does not hold the team key yet.'),
    unreadable: true,
  }

  assert.deepEqual(ids([sealed, post('open', 'The team key is ready')], 'team key'), ['open'])
})

test('a post read twice is found once, as it reads now', () => {
  const posts = [post('a', 'The old words'), post('b', 'words'), post('a', 'The new words')]

  assert.deepEqual(ids(posts, 'words'), ['b', 'a'])
  assert.deepEqual(ids(posts, 'old'), [])
})

test('a match far into a long post shows the words around it', () => {
  const excerpt = find([post('a', `${'Filler words. '.repeat(40)}The invoice is late.`)], 'invoice')

  assert.equal(excerpt[0]?.excerpt, '…The invoice is late.')
})
