import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import { installAgentCli, installCommand, minimaxNodeSupported } from './agent-cli-install.ts'

const GIVES_UP =
  'curl() { command curl --connect-timeout 20 --speed-limit 1024 --speed-time 60 "$@"; }; export -f curl'

test(
  'Pi installs with npm, the way its docs give it',
  { skip: process.platform === 'win32' },
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'npm-'))

    try {
      const npm = path.join(dir, 'npm')

      writeFileSync(npm, '#!/bin/sh\n')
      chmodSync(npm, 0o755)
      assert.deepEqual(installCommand('pi', { PATH: dir }), {
        file: npm,
        shell: false,
        args: ['install', '-g', '@earendil-works/pi-coding-agent'],
      })
      assert.deepEqual(installCommand('opencode', { PATH: dir })?.args, [
        'install',
        '-g',
        'opencode-ai',
      ])
      assert.deepEqual(installCommand('dsh', { PATH: dir })?.args, [
        'install',
        '-g',
        '@deepseek-ai/dsh@latest',
      ])
      assert.deepEqual(installCommand('codebuddy', { PATH: dir })?.args, [
        'install',
        '-g',
        '@tencent-ai/codebuddy-code',
      ])
      assert.deepEqual(installCommand('minimax', { PATH: dir })?.args, [
        'install',
        '-g',
        '@minimax-ai/code',
      ])
      // Without Node.js there is nothing to install Pi with.
      assert.equal(installCommand('pi', { PATH: path.join(dir, 'none') }), null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test(
  "Grok Build and Hermes install with their vendors' own scripts, which need no Node.js",
  { skip: process.platform === 'win32' },
  () => {
    assert.deepEqual(installCommand('grok', { PATH: '' }), {
      file: '/bin/bash',
      args: ['-c', `${GIVES_UP}; curl -fsSL https://x.ai/cli/install.sh | bash`],
    })
    // Its setup asks for a provider in a terminal, which an install from Nuphos has none of.
    assert.deepEqual(installCommand('hermes', { PATH: '' }), {
      file: '/bin/bash',
      args: [
        '-c',
        `${GIVES_UP}; curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive`,
      ],
    })
  },
)

test(
  'Antigravity installs with Google’s own script, which needs no Node.js',
  { skip: process.platform === 'win32' },
  () => {
    assert.deepEqual(installCommand('antigravity', { PATH: '' }), {
      file: '/bin/bash',
      args: ['-c', `${GIVES_UP}; curl -fsSL https://antigravity.google/cli/install.sh | bash`],
    })
  },
)

for (const provider of ['claude-code', 'grok', 'antigravity', 'hermes', 'cursor'] as const)
  test(
    `${provider}'s installer inherits curl timeouts, so a dead download fails instead of hanging`,
    { skip: process.platform === 'win32' },
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'agent-curl-'))

      try {
        const seen = path.join(dir, 'seen')
        // Stands in for curl: fetching the script returns one that calls curl as the vendor's does.
        const curl = path.join(dir, 'curl')

        writeFileSync(
          curl,
          `#!/bin/sh\ncase "$*" in *example.invalid*) echo "$*" > '${seen}';; *) echo 'curl -fsSL -o /dev/null https://example.invalid/cli';; esac\n`,
        )
        chmodSync(curl, 0o755)
        const command = installCommand(provider, { PATH: `${dir}:/usr/bin:/bin` })

        assert.ok(command)
        await promisify(execFile)(command.file, command.args, {
          env: { PATH: `${dir}:/usr/bin:/bin` },
        })
        const args = readFileSync(seen, 'utf8')

        assert.match(args, /--connect-timeout 20 --speed-limit 1024 --speed-time 60/u)
        assert.match(args, /-fsSL -o \/dev\/null https:\/\/example\.invalid\/cli/u)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

test(
  'Without Node.js, CodeBuddy asks for Node.js outside Windows',
  { skip: process.platform === 'win32' },
  async () => {
    await assert.rejects(installAgentCli('codebuddy', { PATH: '' }), {
      message: 'Install Node.js from https://nodejs.org there, then try again.',
    })
  },
)

test('MiniMax Code accepts the Node.js range its package declares', () => {
  for (const ok of ['v22.19.0', 'v22.23.3', 'v24.19.0', 'v26.1.0'])
    assert.ok(minimaxNodeSupported(ok), ok)
  for (const no of ['v22.18.9', 'v23.5.0', 'v20.11.0', 'v27.0.0'])
    assert.ok(!minimaxNodeSupported(no), no)
})

test(
  'MiniMax Code stops before npm when Node.js is too old, and shows npm failures as they are',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'minimax-'))

    try {
      const tool = (name: string, body: string) => {
        writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`)
        chmodSync(path.join(dir, name), 0o755)
      }

      tool(
        'npm',
        'echo "npm error code E404" >&2; echo "npm error 404 tarball not found" >&2; exit 1',
      )
      tool('node', 'echo v23.5.0')
      await assert.rejects(installAgentCli('minimax', { PATH: dir }), /has v23\.5\.0/u)

      tool('node', 'echo v24.19.0')
      tool(
        'npm',
        'echo "npm error code ENOENT" >&2; echo "npm error enoent spawn sh ENOENT" >&2; echo "npm error" >&2; echo "npm error A complete log of this run can be found in: /x.log" >&2; exit 1',
      )
      await assert.rejects(
        installAgentCli('minimax', { PATH: dir }),
        (error: Error) =>
          /spawn sh ENOENT/u.test(error.message) && !/complete log/u.test(error.message),
      )

      tool(
        'npm',
        'echo "npm error code E404" >&2; echo "npm error 404 tarball not found" >&2; exit 1',
      )
      await assert.rejects(
        installAgentCli('minimax', { PATH: dir }),
        /npm error 404 tarball not found/u,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
