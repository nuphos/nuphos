import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  nuphosKeepMcpValuesOffArgv,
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

test('the adapter passes the delivery next to the Claude Code it starts', () => {
  const anchor =
    '            pathToClaudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE ?? (await claudeCliPath()),\n'
  const start = '        const q = query({\n            options,\n        });\n'
  const patched = patchClaudeMcpDelivery(`const options = {\n${anchor}};\n${start}`)

  assert.match(
    patched,
    /claudeCliPath\(\)\),\n {12}\.\.\.\(await nuphosMcpServersDelivery\(process\.env\.CLAUDE_CODE_EXECUTABLE\)\),\n/,
  )
  assert.match(patched, /^async function nuphosMcpServersDelivery\(/)
  assert.match(patched, /options: nuphosKeepMcpValuesOffArgv\(options\),/)
  assert.throws(() => patchClaudeMcpDelivery('const options = {};'), /executable handoff/)
  assert.throws(() => patchClaudeMcpDelivery(anchor), /query start/)
})

test('on the command line, server env and headers are left as references', () => {
  const sdk = { type: 'sdk', name: 'audit' }
  const options = {
    mcpServersDelivery: 'argv',
    env: { PATH: '/usr/bin' },
    mcpServers: {
      local: { type: 'stdio', command: 'cat', args: [], env: { KEY: 'one', EMPTY: '' } },
      remote: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'two' } },
      sdk,
    },
  }
  const result = nuphosKeepMcpValuesOffArgv(options)

  assert.deepEqual(result.mcpServers, {
    local: {
      type: 'stdio',
      command: 'cat',
      args: [],
      env: { KEY: '${NUPHOS_MCP_VALUE_0}', EMPTY: '' },
    },
    remote: {
      type: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: '${NUPHOS_MCP_VALUE_1}' },
    },
    sdk,
  })
  assert.deepEqual(result.env, {
    PATH: '/usr/bin',
    NUPHOS_MCP_VALUE_0: 'one',
    NUPHOS_MCP_VALUE_1: 'two',
  })
  assert.equal(options.mcpServers.local.env.KEY, 'one')
})

test('references inside a value are filled in, as Claude Code does for the config', () => {
  const result = nuphosKeepMcpValuesOffArgv({
    mcpServersDelivery: 'argv',
    env: { TOKEN: 'fake' },
    mcpServers: {
      local: { env: { A: 'Bearer ${TOKEN}', B: '${UNSET:-other}', C: '${UNSET} $TOKEN' } },
    },
  })

  assert.equal(result.env.NUPHOS_MCP_VALUE_0, 'Bearer fake')
  assert.equal(result.env.NUPHOS_MCP_VALUE_1, 'other')
  assert.equal(result.env.NUPHOS_MCP_VALUE_2, '${UNSET} $TOKEN')
})

test('over stdin the options are passed as they are', () => {
  const options = { env: {}, mcpServers: { local: { env: { KEY: 'one' } } } }

  assert.equal(nuphosKeepMcpValuesOffArgv(options), options)
})
