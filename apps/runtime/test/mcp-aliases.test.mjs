import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  aliasedServerName,
  assignMcpServerAliases,
  NUPHOS_SERVER,
  NUPHOS_TOOLS,
} from '../image/mcp-aliases.mjs'

const named = (...names) => names.map((name) => ({ name }))

test('assign renames the matching servers under one suffix and records only them', () => {
  const { renamed, aliases } = assignMcpServerAliases(
    named('nuphos-tools', 'nuphos-credentials', 'other'),
    NUPHOS_SERVER,
  )
  const [tools, credentials, other] = renamed

  assert.match(tools.name, /^nuphos-tools-[0-9a-f]{8}$/u)
  assert.equal(credentials.name, `nuphos-credentials-${tools.name.slice('nuphos-tools-'.length)}`)
  assert.equal(other.name, 'other')
  assert.deepEqual(
    [...aliases],
    [
      [tools.name, 'nuphos-tools'],
      [credentials.name, 'nuphos-credentials'],
    ],
  )
})

test('with recordAll every named server is in the map, renamed or not', () => {
  const { renamed, aliases } = assignMcpServerAliases(
    named('nuphos-tools', 'homelab'),
    NUPHOS_SERVER,
    true,
  )
  const [tools, homelab] = renamed

  assert.match(tools.name, /^nuphos-tools-[0-9a-f]{8}$/u)
  assert.equal(homelab.name, 'homelab')
  assert.deepEqual(
    [...aliases],
    [
      [tools.name, 'nuphos-tools'],
      ['homelab', 'homelab'],
    ],
  )
})

// The shim keeps each open's map under its session's key: two sessions opening
// the same servers take different names, and one open cannot take another's.
test('each open renames anew, so no open of another session can take its names', () => {
  const [first] = assignMcpServerAliases(named('nuphos-tools'), NUPHOS_TOOLS).renamed
  const [second] = assignMcpServerAliases(named('nuphos-tools'), NUPHOS_TOOLS).renamed

  assert.match(first.name, /^nuphos-tools-[0-9a-f]{8}$/u)
  assert.match(second.name, /^nuphos-tools-[0-9a-f]{8}$/u)
  assert.notEqual(first.name, second.name)
})

test('only what the matcher matches is renamed, and a nameless server passes as it is', () => {
  const other = { name: 'other' }
  const nameless = { type: 'http', url: 'http://127.0.0.1:1' }
  const { renamed, aliases } = assignMcpServerAliases(
    [nameless, other, ...named('nuphos-credentials', 'nuphos-tools-v2')],
    NUPHOS_TOOLS,
  )

  assert.equal(renamed[0], nameless)
  assert.equal(renamed[1], other)
  assert.deepEqual(renamed.slice(2), named('nuphos-credentials', 'nuphos-tools-v2'))
  assert.equal(aliases.size, 0)

  // No servers at all, and no matcher: nothing renamed, nothing recorded.
  assert.deepEqual(assignMcpServerAliases([], undefined), { renamed: [], aliases: new Map() })
  assert.deepEqual(assignMcpServerAliases(undefined, undefined), {
    renamed: [],
    aliases: new Map(),
  })
})

test('aliasedServerName answers the session name for ours, and none for a stranger’s', () => {
  const { renamed, aliases } = assignMcpServerAliases(named('nuphos-tools'), NUPHOS_TOOLS)
  const [tools] = renamed

  assert.equal(aliasedServerName(aliases, 'nuphos-tools'), tools.name)
  assert.equal(aliasedServerName(aliases, 'other'), undefined)
  assert.equal(aliasedServerName(undefined, 'nuphos-tools'), undefined)
})
