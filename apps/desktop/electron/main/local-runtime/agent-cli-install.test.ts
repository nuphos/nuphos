import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import { findAgentCli } from './agent-cli-find.ts'
import { installAgentCli, installCommand } from './agent-cli-install.ts'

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
      assert.deepEqual(installCommand('pi', { PATH: dir, HOME: dir }), {
        file: npm,
        shell: false,
        args: [
          'install',
          '-g',
          '--prefix',
          path.join(dir, '.local'),
          '@earendil-works/pi-coding-agent',
        ],
      })
      assert.deepEqual(installCommand('opencode', { PATH: dir, HOME: dir })?.args, [
        'install',
        '-g',
        '--prefix',
        path.join(dir, '.local'),
        'opencode-ai',
      ])
      assert.deepEqual(installCommand('dsh', { PATH: dir, HOME: dir })?.args, [
        'install',
        '-g',
        '--prefix',
        path.join(dir, '.local'),
        '@deepseek-ai/dsh@latest',
      ])
      assert.deepEqual(installCommand('codebuddy', { PATH: dir, HOME: dir })?.args, [
        'install',
        '-g',
        '--prefix',
        path.join(dir, '.local'),
        '@tencent-ai/codebuddy-code',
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

test(
  'An npm install lands where the agent is looked for, even when npm\'s own prefix is not on PATH',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'npm-'))

    try {
      const home = path.join(dir, 'home')
      const bin = path.join(dir, 'bin')
      const npm = path.join(bin, 'npm')

      mkdirSync(home)
      mkdirSync(bin)
      // An npm whose default prefix is outside PATH, like a version manager's.
      writeFileSync(
        npm,
        [
          '#!/bin/sh',
          `prefix=${JSON.stringify(path.join(dir, 'node'))}`,
          'while [ $# -gt 0 ]; do [ "$1" = --prefix ] && prefix=$2; shift; done',
          'mkdir -p "$prefix/bin" && printf "#!/bin/sh\\n" > "$prefix/bin/codebuddy" && chmod 755 "$prefix/bin/codebuddy"',
        ].join('\n'),
      )
      chmodSync(npm, 0o755)
      const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin` }

      await installAgentCli('codebuddy', env)
      assert.equal(findAgentCli('codebuddy', env), path.join(home, '.local', 'bin', 'codebuddy'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
