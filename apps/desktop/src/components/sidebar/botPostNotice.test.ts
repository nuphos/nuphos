import assert from 'node:assert/strict'
import { test } from 'node:test'

import { freshBotPosts, seenActivity } from './botPostNotice.ts'

import type { AgentConversation } from '../../api/agent-types.ts'

const nova = { id: 'nova', name: 'Nova', agent: {} }
const ann = { id: 'ann', name: 'Ann Lee' }
const chat = (over: Partial<AgentConversation> = {}) =>
  ({
    sessionId: 'chat',
    kind: 'channel',
    title: 'Nova',
    watching: true,
    faces: [nova],
    activitySeq: 2,
    readSeq: 1,
    lastActiveAt: '2026-12-24T08:00:00.000Z',
    lastMessage: { text: 'Done', from: 'Nova' },
    ...over,
  }) as AgentConversation

const before = seenActivity(null, [chat({ activitySeq: 1 })])
const speakers = (over: Partial<AgentConversation>, seen = before) =>
  freshBotPosts(seen, [chat(over)]).map((post) => post.speaker)

test('what the first listing finds was already there, so nothing is announced', () => {
  assert.deepEqual(freshBotPosts(null, [chat()]), [])
})

test('a Bot’s new post is announced, once', () => {
  assert.deepEqual(speakers({}), ['Nova'])
  assert.deepEqual(speakers({}, seenActivity(before, [chat()])), [])
})

test('an older listing landing late does not make a post new again', () => {
  const after = seenActivity(seenActivity(before, [chat()]), [chat({ activitySeq: 1 })])

  assert.deepEqual(speakers({}, after), [])
})

test('the phone’s rules hold: watched, unread, not Slack’s, not an agent’s own session', () => {
  assert.deepEqual(speakers({ watching: false }), [])
  assert.deepEqual(speakers({ readSeq: 2 }), [])
  assert.deepEqual(speakers({ external: 'slack' }), [])
  assert.deepEqual(speakers({ kind: undefined }), [])
})

test('only a Bot’s post counts, in its own chat and in a group', () => {
  assert.deepEqual(speakers({ lastMessage: { text: 'Hi', mine: true } }), [])
  const group = { group: true as const, faces: [ann, nova] }

  assert.deepEqual(speakers({ ...group, lastMessage: { text: 'Hi', from: 'Ann' } }), [])
  assert.deepEqual(speakers({ ...group, lastMessage: { text: 'Hi', from: 'Nova' } }), ['Nova'])
})

test('a chat not listed before is announced only for new activity', () => {
  const started = { sessionId: 'new', activitySeq: 1, readSeq: 0 }

  assert.deepEqual(speakers({ ...started, lastActiveAt: '2026-12-24T08:01:00.000Z' }), ['Nova'])
  // Joined or brought back from the archive, with an old unread post.
  assert.deepEqual(speakers({ ...started, lastActiveAt: '2026-12-01T08:00:00.000Z' }), [])
})
