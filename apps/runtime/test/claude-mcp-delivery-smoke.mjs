/* eslint-disable sonarjs/no-internal-api-use -- Regression tests exercise the exact pinned adapter bundle patched in the runtime image. */
// A computer's own Claude Code older than 2.1.326 cannot read MCP servers over
// stdin, the SDK default from 0.3.333 on (#5541). The patched adapter must ask
// that Claude Code for its version and choose --mcp-config explicitly, which on
// the pinned SDK also silences its deprecation warning for the implicit default.
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ClaudeAcpAgent } from '../image/claude-agent-acp/node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js'

test(
  'an old Claude Code gets its MCP servers through --mcp-config, chosen explicitly',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mcp-delivery-'))
    const calls = join(dir, 'calls')
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const config = join(dir, 'config')
    const path = join(dir, 'path')
    const cli = join(dir, 'claude')
    writeFileSync(
      cli,
      `#!/bin/sh
echo "$*" >> ${calls}
[ "$1" = --version ] && echo "2.1.318 (Claude Code)" && exit 0
while [ $# -gt 0 ]; do
  [ "$1" = --mcp-config ] && echo "$2" > ${path} && cp "$2" ${config}
  shift
done
exit 0
`,
    )
    chmodSync(cli, 0o755)
    const warnings = []
    process.on('warning', (warning) => warnings.push(warning.code))
    // Set where Nuphos runs the tests itself, it would bridge the http server below.
    delete process.env.OPENAB_CREDENTIALS_DIR
    process.env.CLAUDE_CODE_EXECUTABLE = cli
    process.env.CLAUDE_CONFIG_DIR = join(dir, '.claude')

    const agent = new ClaudeAcpAgent(
      { sessionUpdate: async () => {} },
      { log: () => {}, error: () => {} },
    )
    await agent
      .newSession({
        cwd: dir,
        mcpServers: [
          {
            name: 'demo',
            command: 'cat',
            args: [],
            env: [{ name: 'KEY', value: 'fake-env-value' }],
          },
          {
            type: 'http',
            name: 'remote',
            url: 'http://127.0.0.1:1/mcp',
            headers: [{ name: 'Authorization', value: 'Bearer fake-header-value' }],
          },
        ],
      })
      .catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 100))
    await agent.dispose().catch(() => {})

    const started = readFileSync(calls, 'utf8')
      .split('\n')
      .filter((line) => line && line !== '--version')
    assert.ok(started.length > 0, 'Claude Code was not started')
    assert.ok(
      started.every((line) => line.includes('--mcp-config')),
      '--mcp-config was not on the command line',
    )
    const values = ['fake-env-value', 'fake-header-value']
    for (const value of values) {
      assert.ok(
        started.every((line) => !line.includes(value)),
        `${value} was on the command line`,
      )
    }
    const received = readFileSync(config, 'utf8')
    for (const value of values) {
      assert.ok(received.includes(value), `Claude Code did not get ${value}`)
    }
    assert.ok(!existsSync(readFileSync(path, 'utf8').trim()), 'the config file was not removed')

    // The SDK rejects this combination while the query is still being built.
    process.env.TMPDIR = dir
    await assert.rejects(
      agent.newSession({
        cwd: dir,
        mcpServers: [{ name: 'demo', command: 'cat', args: [], env: [] }],
        _meta: { claudeCode: { options: { permissionPromptToolName: 'x' } } },
      }),
      /permissionPromptToolName/,
    )
    const left = readdirSync(dir).filter((name) => name.startsWith('nuphos-mcp-'))
    assert.deepEqual(left, [], 'the config file was left after a failed start')
    assert.ok(
      !warnings.includes('CLAUDE_SDK_MCP_SERVERS_ARGV_DEPRECATED'),
      `the SDK picked the delivery itself: ${warnings.join(', ')}`,
    )
  },
)
