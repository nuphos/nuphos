import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { memberPresenceNote, nameFrom } from '../agent/presenceReason'

import { offlineMembers, offlineNotice } from './botPresenceRuntime'

import type { ChannelAgent } from '../../api/agent-types'

const noop = () => null
const bot = (title: string, presence: ChannelAgent['presence'], ownerId = 'o'): ChannelAgent => ({
  sessionId: title.toLowerCase(),
  title,
  ownerId,
  ...(presence ? { presence } : {}),
})
const names = (id: string) => (id === 'o' ? 'Olga' : undefined)

test('a group chat reports a member Bot that cannot reply for any reason, not only an offline computer', () => {
  const reasons = [
    'owner_removed',
    'runtime_deleted',
    'runtime_disabled',
    'computer_offline',
    'sign_in_required',
    'usage_limit',
  ] as const

  for (const reason of reasons) {
    const notice = offlineNotice([bot('Scribe', { state: 'offline', reason })], 'viewer', names)

    assert.ok(notice?.text.startsWith('Scribe: '), `${reason}: ${notice?.text}`)
  }
  assert.equal(offlineNotice([bot('Atlas', { state: 'busy' })], 'viewer', names), undefined)
  assert.deepEqual(
    offlineMembers([bot('Atlas', { state: 'online' }), bot('Atlas2', undefined)]).length,
    0,
  )
})

test('a teammate is told whom to ask, and gets no fix they cannot run', () => {
  const notice = offlineNotice(
    [bot('Scribe', { state: 'offline', reason: 'computer_offline' })],
    'viewer',
    names,
    noop,
  )

  assert.equal(
    notice?.text,
    'Scribe: The computer this Bot runs on is asleep or disconnected. Ask Olga to reconnect this Bot.',
  )
  assert.equal(notice?.kind, 'offline')
  assert.equal(notice?.action, null)
})

test("the Bot's owner gets the fix, which opens the Bot's details", () => {
  const opened: string[] = []
  const notice = offlineNotice(
    [bot('Scribe', { state: 'offline', reason: 'sign_in_required' }, 'me')],
    'me',
    names,
    (id) => opened.push(id),
  )

  assert.equal(notice?.kind, 'signIn')
  assert.equal(notice?.action?.label, 'Sign in again')
  notice?.action?.run()
  assert.deepEqual(opened, ['scribe'])

  const gone = offlineNotice(
    [bot('Scribe', { state: 'offline', reason: 'runtime_deleted' }, 'me')],
    'me',
    names,
    noop,
  )

  assert.equal(gone?.action?.label, 'Switch runtime')
  assert.match(gone?.text ?? '', /runtime was deleted\. Switch this Bot to another runtime\.$/)
})

test('several Bots that cannot reply are all named with their state', () => {
  const notice = offlineNotice(
    [
      bot('Atlas', { state: 'online' }),
      bot('Scribe', { state: 'offline', reason: 'computer_offline' }),
      bot('Quill', { state: 'offline', reason: 'usage_limit' }),
    ],
    'me',
    names,
    noop,
  )

  assert.equal(notice?.text, 'Scribe (Offline) and Quill (Out of usage) can’t reply right now.')
  assert.equal(notice?.action, null)
})

test('the composer and the Share card name the owner by one rule: only from the chat', () => {
  // A teammate's public Bot joined a chat its owner is not in.
  const agents = [bot('Scribe', { state: 'offline', reason: 'computer_offline' })]
  const people = [{ id: 'viewer', name: 'Vic' }]
  const note =
    'The computer this Bot runs on is asleep or disconnected. Ask the Bot’s owner to fix this.'

  assert.equal(offlineNotice(agents, 'viewer', nameFrom(people), noop)?.text, `Scribe: ${note}`)
  assert.equal(memberPresenceNote(agents, 'viewer', people)({ id: 'scribe' }), note)

  // Once the owner is in the chat, both name them.
  const withOwner = [...people, { id: 'o', name: 'Olga' }]
  const named =
    'The computer this Bot runs on is asleep or disconnected. Ask Olga to reconnect this Bot.'

  assert.equal(offlineNotice(agents, 'viewer', nameFrom(withOwner), noop)?.text, `Scribe: ${named}`)
  assert.equal(memberPresenceNote(agents, 'viewer', withOwner)({ id: 'scribe' }), named)
})
