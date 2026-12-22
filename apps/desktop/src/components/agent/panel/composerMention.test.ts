import assert from 'node:assert/strict'
import test from 'node:test'

import {
  deviceDetail,
  matchDevices,
  matchMembers,
  matchSessions,
  mentionQuery,
  sessionMentionUrl,
} from './composerMention.ts'

import type { TeamMember } from '../../../types'

const member = (id: string, name: string, email: string, removedAt?: string) =>
  ({
    id,
    name,
    username: id,
    email,
    avatarURL: '',
    role: 'EDITOR',
    joinedAt: '',
    removedAt,
  }) as TeamMember

test('a mention starts at a line start or after whitespace, never inside a word', () => {
  assert.equal(mentionQuery('@'), '')
  assert.equal(mentionQuery('hey @ali'), 'ali')
  assert.equal(mentionQuery('line\n@bo'), 'bo')
  assert.equal(mentionQuery('mail me at a@b'), null)
  // A space no longer ends the query: the menu closes because nothing matches it.
  assert.equal(mentionQuery('@alice done'), 'alice done')
  assert.deepEqual(
    matchMembers([member('a', 'Alice Chen', 'alice@example.test')], 'alice done'),
    [],
  )
})

test('members match by name or email, case-insensitively, skipping removed ones', () => {
  const members = [
    member('a', 'Alice Chen', 'alice@example.test'),
    member('b', 'Bob', 'bob@zeabur.com'),
    member('c', 'Carol', 'carol@zeabur.com', '2026-01-01'),
  ]

  assert.deepEqual(
    matchMembers(members, 'ALI').map((m) => m.id),
    ['a'],
  )
  assert.deepEqual(
    matchMembers(members, 'zeabur').map((m) => m.id),
    ['b'],
  )
  assert.deepEqual(
    matchMembers(members, '').map((m) => m.id),
    ['a', 'b'],
  )
})

test("a session mention is the session's canonical link", () => {
  assert.equal(sessionMentionUrl('t1', 's/1'), 'https://nuphos.ai/teams/t1/agent/s%2F1')
})

test('devices match by label, case-insensitively', () => {
  const devices = [
    { deviceId: 'd1', label: "Ann's MacBook Pro", platform: 'darwin' },
    { deviceId: 'd2', label: 'build-box', platform: 'linux' },
  ]

  assert.deepEqual(
    matchDevices(devices, 'macbook').map((d) => d.deviceId),
    ['d1'],
  )
  assert.equal(matchDevices(devices, '').length, 2)
})

const mac = (deviceId: string, available?: boolean) => ({
  deviceId,
  label: 'MacBook-Pro.local',
  platform: 'darwin',
  available,
})

test('a device only gets a detail when another one has the same label', () => {
  const devices = [mac('aaaa1111', true), mac('bbbb2222', false)]

  assert.equal(deviceDetail(devices[0], devices), 'Online · 1111')
  assert.equal(deviceDetail(devices[1], devices), 'Offline · 2222')
  assert.equal(deviceDetail(devices[0], [devices[0]]), '')
})

test('chats match by title, first message or linked PR, never a channel or the chat itself', () => {
  const chat = (sessionId: string, title: string, extra = {}) =>
    ({ sessionId, title, firstMessage: '', lastActiveAt: '', ...extra }) as never
  const chats = [
    chat('a', 'Deploy agent'),
    chat('b', '', { firstMessage: 'deploy the docs' }),
    chat('c', 'Review', { linkedResources: [{ title: 'Fix deploy race' }] }),
    chat('d', 'Deploy room', { kind: 'channel' }),
    chat('e', 'Deploy here'),
  ]

  assert.deepEqual(
    matchSessions(chats, 'DEPLOY', 'e').map((s: { sessionId: string }) => s.sessionId),
    ['a', 'b', 'c'],
  )
  assert.equal(matchSessions(chats, '', undefined, 2).length, 2)
})

test('a surname or a full name narrows people, a sentence matches no one', () => {
  const members = [
    member('ms', 'Maria Silva', 'ms@example.test'),
    member('mz', 'Maria Souza', 'mz@example.test'),
    member('pb', "Pan's Nuphos Engineer", 'pb@example.test'),
  ]
  const ids = (query: string) => matchMembers(members, query).map((m) => m.id)

  assert.equal(mentionQuery('hi @Maria Si'), 'Maria Si')
  assert.equal(mentionQuery('hi @ there'), null)
  assert.deepEqual(ids('silva'), ['ms'])
  assert.deepEqual(ids('Maria '), ['ms', 'mz'])
  assert.deepEqual(ids('maria so'), ['mz'])
  assert.deepEqual(ids("Pan's\u00a0Nuphos"), ['pb'])
  assert.deepEqual(ids('maria how are you'), [])
})
