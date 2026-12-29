import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  nuphosMcpConfigFile,
  nuphosMcpServersDelivery,
  patchClaudeMcpDelivery,
} from '../image/claude-agent-acp/mcp-delivery.mjs'

const version = (output) => async () => output

test('a Claude Code older than 2.1.326 gets MCP servers on its command line', async () => {
  for (const output of ['2.1.318 (Claude Code)', '2.1.325 (Claude Code)', '1.9.999 (Claude Code)'])
    assert.deepEqual(await nuphosMcpServersDelivery(`/old/${output}`, version(output)), {
      mcpServersDelivery: 'argv',
    })
})

test('a current Claude Code and the bundled one keep the SDK default', async () => {
  for (const output of [
    '2.1.326 (Claude Code)',
    '2.1.333 (Claude Code)',
    '2.2.0 (Claude Code)',
    '3.0.0 (Claude Code)',
    'Warning: Node 22.1.0 is old\n2.1.333 (Claude Code)',
  ])
    assert.deepEqual(await nuphosMcpServersDelivery(`/new/${output}`, version(output)), {})
  assert.deepEqual(await nuphosMcpServersDelivery(undefined), {})
})

test('a Claude Code whose version cannot be read falls back to the command line', async () => {
  const fail = async () => Promise.reject(new Error('ENOENT'))

  assert.deepEqual(await nuphosMcpServersDelivery('/missing/claude', fail), {
    mcpServersDelivery: 'argv',
  })
  for (const output of [
    'unknown',
    '2.1.326-beta.1 (Claude Code)',
    'Node 3.0.0\n2.1.318 (Claude Code)',
  ])
    assert.deepEqual(await nuphosMcpServersDelivery(`/odd/${output}`, version(output)), {
      mcpServersDelivery: 'argv',
    })
})

test('the version is read once per executable', async () => {
  let reads = 0
  const read = async () => (reads++, '2.1.318 (Claude Code)')

  await nuphosMcpServersDelivery('/once/claude', read)
  await nuphosMcpServersDelivery('/once/claude', read)
  assert.equal(reads, 1)
})

test(
  'the executable is asked for its version',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-version-'))
    const file = join(dir, 'claude')
    writeFileSync(file, '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.318 (Claude Code)"\n')
    chmodSync(file, 0o755)

    assert.deepEqual(await nuphosMcpServersDelivery(file), { mcpServersDelivery: 'argv' })
  },
)

test('the adapter passes the delivery, writes the config file and removes it', () => {
  const anchor =
    '            pathToClaudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE ?? (await claudeCliPath()),\n'
  const start =
    '        const q = query({\n            prompt: input,\n            options,\n        });\n'
  const started = '                initializationResult = await q.initializationResult();\n'
  const patched = patchClaudeMcpDelivery(`const options = {\n${anchor}};\n${start}${started}`)

  assert.match(
    patched,
    /claudeCliPath\(\)\),\n {12}\.\.\.\(await nuphosMcpServersDelivery\(process\.env\.CLAUDE_CODE_EXECUTABLE\)\),\n/,
  )
  assert.match(patched, /^async function nuphosMcpServersDelivery\(/)
  assert.match(patched, /await nuphosMcpConfigFile\(options\);/)
  assert.match(patched, /options: nuphosMcp\.options \}/)
  assert.match(
    patched,
    /await nuphosMcp\.remove\(\);\n {12}settingsManager\.dispose\(\);\n {12}throw error;/,
  )
  assert.match(patched, /initializationResult\(\)\.finally\(nuphosMcp\.remove\);/)
  assert.throws(() => patchClaudeMcpDelivery('const options = {};'), /executable handoff/)
  assert.throws(() => patchClaudeMcpDelivery(anchor), /query start/)
  assert.throws(() => patchClaudeMcpDelivery(`${anchor}${start}`), /initialization/)
})

test('on argv the servers are passed in a file only the user can read', async () => {
  const sdk = { type: 'sdk', name: 'audit' }
  const local = { type: 'stdio', command: 'cat', args: ['--key', 'one'], env: { KEY: 'two' } }
  const remote = { type: 'http', url: 'https://example.com/mcp', headers: { Auth: 'three' } }
  const options = {
    mcpServersDelivery: 'argv',
    env: { PATH: '/usr/bin' },
    extraArgs: { 'replay-user-messages': '' },
    mcpServers: { local, remote, sdk },
  }
  const { options: passed, remove } = await nuphosMcpConfigFile(options)
  const file = passed.extraArgs['mcp-config']

  try {
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mcpServers: { local, remote } })
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.deepEqual(passed.mcpServers, { sdk })
    assert.equal(passed.extraArgs['replay-user-messages'], '')
    assert.equal(passed.env, options.env)
    assert.equal(options.mcpServers.local, local)
  } finally {
    await remove()
  }
  assert.equal(existsSync(file), false)
})

test('over stdin, or with no server outside the adapter, the options are passed as they are', async () => {
  for (const options of [
    { mcpServers: { local: { env: { KEY: 'one' } } } },
    { mcpServersDelivery: 'argv', mcpServers: { audit: { type: 'sdk' } } },
    { mcpServersDelivery: 'argv' },
  ])
    assert.equal((await nuphosMcpConfigFile(options)).options, options)
})
