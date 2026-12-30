import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMcpAliasStore } from '../image/mcp-aliases.mjs'

const NUPHOS = /^nuphos-/u
const named = (...names) => names.map((name) => ({ name }))

test('assign renames the matching servers under one suffix and records only them', () => {
  const store = createMcpAliasStore()
  const [tools, credentials, other] = store.assign(
    's1',
    named('nuphos-tools', 'nuphos-credentials', 'other'),
    NUPHOS,
  )

  assert.match(tools.name, /^nuphos-tools-[0-9a-f]{8}$/u)
  assert.equal(credentials.name, `nuphos-credentials-${tools.name.slice('nuphos-tools-'.length)}`)
  assert.equal(other.name, 'other')
  assert.deepEqual(
    [...store.resolve('s1')],
    [
      [tools.name, 'nuphos-tools'],
      [credentials.name, 'nuphos-credentials'],
    ],
  )
  // Without a key the latest session answers; an unknown key answers with none.
  assert.deepEqual([...store.resolve()], [...store.resolve('s1')])
  assert.equal(store.resolve('s2').size, 0)
})

test('a later assign for one session leaves another session’s aliases alone', () => {
  const store = createMcpAliasStore()
  const [{ name: first }] = store.assign('s1', named('nuphos-tools'), NUPHOS)
  const [{ name: second }] = store.assign('s2', named('nuphos-tools'), NUPHOS)

  assert.notEqual(first, second)
  assert.deepEqual([...store.resolve('s1')], [[first, 'nuphos-tools']])

  // Opening again with no matching server clears only that session.
  store.assign('s1', named('other'), NUPHOS)
  assert.equal(store.resolve('s1').size, 0)
  assert.deepEqual([...store.resolve('s2')], [[second, 'nuphos-tools']])
  assert.deepEqual([...store.resolve()], [[second, 'nuphos-tools']])

  store.clear('s2')
  assert.equal(store.resolve('s2').size, 0)
  store.assign('s1', named('nuphos-tools'), NUPHOS)
  store.clear()
  assert.equal(store.resolve('s1').size, 0)
  assert.equal(store.resolve().size, 0)
})

test('rebind gives a provisional key’s map to the session, replacing its old one', () => {
  const store = createMcpAliasStore()
  const [{ name: first }] = store.assign('s1', named('nuphos-tools'), NUPHOS)
  const provisional = {}
  const [{ name: second }] = store.assign(provisional, named('nuphos-tools'), NUPHOS)

  store.rebind(provisional, 's1')
  assert.deepEqual([...store.resolve('s1')], [[second, 'nuphos-tools']])
  assert.notEqual(second, first)

  // Reopened under a provisional key with no matching server: the old map goes.
  const reopened = {}
  store.assign(reopened, [], NUPHOS)
  store.rebind(reopened, 's1')
  assert.equal(store.resolve('s1').size, 0)
})
