import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import { findAgentCli } from './agent-cli-find.ts'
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
      assert.deepEqual(installCommand('minimax', { PATH: dir, HOME: dir })?.args, [
        'install',
        '-g',
        '--prefix',
        path.join(dir, '.local'),
        '@minimax-ai/code',
      ])
      assert.deepEqual(installCommand('copilot', { PATH: dir, HOME: dir })?.args, [
        'install',
        '-g',
        '--prefix',
        path.join(dir, '.local'),
        '@github/copilot',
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

for (const provider of ['claude-code', 'grok', 'antigravity', 'hermes', 'cursor', 'omp'] as const)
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

test(
  "An npm install lands where the agent is looked for, even when npm's own prefix is not on PATH",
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

// The real npm, against a registry on this machine: nothing leaves it, and nothing is installed outside the
// temporary directory. It is the install-then-look-up path the fake npm above only imitates.
test(
  "The real npm installs CodeBuddy where Desktop finds it, with npm's own prefix off PATH",
  { skip: process.platform === 'win32' || !onPathCmd('npm') },
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'npm-'))
    const name = '@tencent-ai/codebuddy-code'
    let registry: ReturnType<typeof createServer> | undefined

    try {
      const pkg = path.join(dir, 'package')

      mkdirSync(path.join(pkg, 'bin'), { recursive: true })
      writeFileSync(
        path.join(pkg, 'package.json'),
        JSON.stringify({ name, version: '1.0.0', bin: { codebuddy: 'bin/codebuddy' } }),
      )
      writeFileSync(path.join(pkg, 'bin', 'codebuddy'), '#!/bin/sh\necho 1.0.0\n')
      chmodSync(path.join(pkg, 'bin', 'codebuddy'), 0o755)
      execFileSync('/usr/bin/tar', ['czf', 'pkg.tgz', 'package'], { cwd: dir })
      const tarball = readFileSync(path.join(dir, 'pkg.tgz'))

      registry = createServer((request, response) => {
        const base = `http://127.0.0.1:${(registry?.address() as { port: number }).port}`

        response.setHeader('content-type', 'application/json')
        if (request.url?.endsWith('.tgz')) return response.end(tarball)
        response.end(
          JSON.stringify({
            name,
            'dist-tags': { latest: '1.0.0' },
            versions: {
              '1.0.0': {
                name,
                version: '1.0.0',
                bin: { codebuddy: 'bin/codebuddy' },
                dist: {
                  tarball: `${base}/pkg.tgz`,
                  integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
                },
              },
            },
          }),
        )
      })
      await new Promise<void>((resolve) => registry?.listen(0, '127.0.0.1', resolve))
      const home = path.join(dir, 'home')
      const bin = path.join(dir, 'bin')

      mkdirSync(home)
      mkdirSync(bin)
      // Only symlinks to node and npm are on PATH, as with a version manager.
      for (const tool of ['node', 'npm']) symlinkSync(onPathCmd(tool) ?? '', path.join(bin, tool))
      const env = {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        npm_config_registry: `http://127.0.0.1:${(registry.address() as { port: number }).port}`,
        npm_config_cache: path.join(dir, 'cache'),
        npm_config_userconfig: path.join(dir, 'npmrc'),
        npm_config_globalconfig: path.join(dir, 'global-npmrc'),
        // npm's own prefix: off PATH, and inside the temporary directory.
        npm_config_prefix: path.join(dir, 'own-prefix'),
        npm_config_update_notifier: 'false',
      }

      await installAgentCli('codebuddy', env)
      assert.equal(findAgentCli('codebuddy', env), path.join(home, '.local', 'bin', 'codebuddy'))
    } finally {
      registry?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

function onPathCmd(name: string): string | undefined {
  return (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((dir) => path.join(dir, name))
    .find((file) => existsSync(file))
}
