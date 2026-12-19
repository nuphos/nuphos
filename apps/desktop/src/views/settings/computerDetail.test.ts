import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cliGroups } from './computerDetail.ts'

import type { RuntimeInstance } from '../../types/runtime'

const agent = (id: string, provider: string, local: Record<string, unknown> = {}) =>
  ({
    id,
    provider,
    local: { online: true, signedIn: true, ...local },
  }) as unknown as RuntimeInstance

test('accounts of one CLI share a group, in catalog order', () => {
  const groups = cliGroups([
    agent('a', 'claude-code'),
    agent('b', 'codex'),
    agent('c', 'claude-code'),
  ])

  assert.deepEqual(
    groups.map((group) => [group.provider, group.accounts.map((account) => account.id)]),
    [
      ['claude-code', ['a', 'c']],
      ['codex', ['b']],
    ],
  )
})

test('CLIs with no account that can run are listed last', () => {
  const groups = cliGroups([
    agent('a', 'claude-code', { signedIn: false }),
    agent('b', 'codex'),
    agent('c', 'grok', { online: false }),
  ])

  assert.deepEqual(
    groups.map((group) => [group.provider, group.connected]),
    [
      ['codex', true],
      ['claude-code', false],
      ['grok', false],
    ],
  )
})

test('one account that can run connects its CLI', () => {
  const [group] = cliGroups([agent('a', 'codex', { signedIn: false }), agent('b', 'codex')])

  assert.equal(group?.connected, true)
})
