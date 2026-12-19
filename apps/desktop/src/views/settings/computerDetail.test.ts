import assert from 'node:assert/strict'
import { test } from 'node:test'

import { accountState, cliGroups } from './computerDetail.ts'

import type { RuntimeInstance } from '../../types/runtime'

const agent = (id: string, provider: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    provider,
    status: 'active',
    ...extra,
    local: { online: true, signedIn: true, ...(extra.local as object) },
  }) as unknown as RuntimeInstance

const names = (list: { provider: string }[]) => list.map((group) => group.provider)

test('accounts of one CLI share a group, in the order given', () => {
  const { connected } = cliGroups([
    agent('a', 'codex'),
    agent('b', 'claude-code'),
    agent('c', 'codex'),
  ])

  assert.deepEqual(
    connected.map((group) => [group.provider, group.accounts.map((account) => account.id)]),
    [
      ['codex', ['a', 'c']],
      ['claude-code', ['b']],
    ],
  )
})

test('a CLI with no account that can run is not connected', () => {
  const { connected, rest } = cliGroups([
    agent('a', 'claude-code', { local: { signedIn: false } }),
    agent('b', 'codex'),
    agent('c', 'grok', { local: { online: false } }),
    agent('d', 'gemini', { status: 'disabled' }),
    agent('e', 'opencode', { deletion: { state: 'deleting' } }),
    agent('f', 'cursor', { notReady: true }),
  ])

  assert.deepEqual(names(connected), ['codex'])
  assert.deepEqual(names(rest), ['claude-code', 'grok', 'gemini', 'opencode', 'cursor'])
})

test('one account that can run connects its CLI', () => {
  const { connected } = cliGroups([
    agent('a', 'codex', { local: { signedIn: false } }),
    agent('b', 'codex'),
  ])

  assert.deepEqual(names(connected), ['codex'])
})

test('an account says why it cannot run, and nothing when it can', () => {
  assert.equal(accountState(agent('a', 'codex')), null)
  assert.equal(accountState(agent('a', 'codex', { status: 'disabled' })), 'Disabled')
  assert.equal(accountState(agent('a', 'codex', { deletion: { state: 'deleting' } })), 'Deleting…')
  assert.equal(accountState(agent('a', 'codex', { local: { signedIn: false } })), 'Signed out')
  assert.equal(accountState(agent('a', 'codex', { notReady: true })), 'Starting…')
})
