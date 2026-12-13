import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { agentUpdate, npmPrefix, npmUpdate } from './agent-update-request.ts'

const CODEX = '/home/u/.npm-global/lib/node_modules/@openai/codex/bin/codex.js'

function resolvers() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

function host(
  over: { file?: string | null; install?: () => Promise<void>; ownsMachine?: boolean } = {},
) {
  const calls = {
    installs: [] as [string, string][],
    restarts: [] as string[],
    changes: 0,
    passed: [] as unknown[],
  }
  const { promise: done, resolve: finish } = resolvers()
  const updates = agentUpdate({
    ownsMachine: over.ownsMachine ?? true,
    locate: async () => (over.file === undefined ? CODEX : over.file),
    install: async (prefix, pkg) => {
      calls.installs.push([prefix, pkg])
      await over.install?.()
    },
    restart: async (provider) => calls.restarts.push(provider),
    changed: () => {
      calls.changes++
      if (!status().agentUpdate?.updating) finish()
    },
  })
  // Both kinds of host hand back a handler when given one; the default only narrows the type.
  const [status, handle = () => Promise.reject(new Error('No handler'))] = updates.wrap(
    () => ({ cliVersion: '1.0.0' }),
    async (request) => {
      calls.passed.push(request)

      return { ok: true }
    },
  )

  return { status, handle, calls, done }
}

test('npmPrefix finds where npm installed a CLI, and nothing when npm did not', () => {
  assert.equal(npmPrefix(CODEX, '@openai/codex'), '/home/u/.npm-global')
  assert.equal(
    npmPrefix('/usr/local/lib/node_modules/opencode-ai/bin/opencode', 'opencode-ai'),
    '/usr/local',
  )
  assert.equal(
    npmPrefix('/home/u/.local/share/claude/versions/2.1.0', '@anthropic-ai/claude-code'),
    null,
  )
  // Another package's directory whose name only starts the same.
  assert.equal(npmPrefix('/p/lib/node_modules/@openai/codex-extra/bin/x', '@openai/codex'), null)
})

test('updates the named CLI where npm installed it, then restarts only that agent', async () => {
  const { status, handle, calls, done } = host()

  assert.deepEqual(status(), { cliVersion: '1.0.0', agentUpdate: {} })
  assert.deepEqual(await handle({ method: 'agentUpdate', provider: 'codex' }), {})
  assert.deepEqual(status().agentUpdate, { updating: 'codex' })
  await done
  assert.deepEqual(calls.installs, [['/home/u/.npm-global', '@openai/codex']])
  assert.deepEqual(calls.restarts, ['codex'])
  assert.deepEqual(status().agentUpdate, {})
  assert.deepEqual(calls.passed, [])
})

test('takes only the CLIs it knows, by name, and installs nothing else', async () => {
  const { handle, calls } = host()

  for (const provider of [
    'grok',
    'codex; rm -rf ~',
    '@openai/codex',
    'constructor',
    'toString',
    undefined,
    7,
  ])
    await assert.rejects(handle({ method: 'agentUpdate', provider }), /does not update this way/u)
  assert.deepEqual(calls.installs, [])
  assert.equal(calls.changes, 0)
})

test('passes every other request through', async () => {
  const { handle, calls } = host()

  assert.deepEqual(await handle({ method: 'update' }), { ok: true })
  assert.deepEqual(calls.passed, [{ method: 'update' }])
  assert.deepEqual(calls.installs, [])
})

test('a computer that is not a Box neither offers it nor takes it', async () => {
  const { status, handle, calls } = host({ ownsMachine: false })

  assert.deepEqual(status(), { cliVersion: '1.0.0' })
  assert.deepEqual(await handle({ method: 'agentUpdate', provider: 'codex' }), { ok: true })
  assert.deepEqual(calls.passed, [{ method: 'agentUpdate', provider: 'codex' }])
  assert.deepEqual(calls.installs, [])
})

test('takes one update at a time', async () => {
  const installing = resolvers()
  const { handle, calls, done } = host({ install: () => installing.promise })

  await handle({ method: 'agentUpdate', provider: 'codex' })
  await assert.rejects(handle({ method: 'agentUpdate', provider: 'pi' }), /Codex is updating/u)
  await new Promise((resolve) => setImmediate(resolve))
  installing.resolve()
  await done
  assert.equal(calls.installs.length, 1)
})

test('a failed install says why, keeps the agent running, and clears on the next try', async () => {
  const { status, handle, calls, done } = host({
    install: () => Promise.reject(new Error('npm error code EACCES')),
  })

  await handle({ method: 'agentUpdate', provider: 'codex' })
  await done
  assert.deepEqual(status().agentUpdate, {
    error: { provider: 'codex', message: 'npm error code EACCES' },
  })
  assert.deepEqual(calls.restarts, [])
  await handle({ method: 'agentUpdate', provider: 'codex' })
  assert.deepEqual(status().agentUpdate, { updating: 'codex' })
})

test('a CLI npm did not install is left alone, with where to update it', async () => {
  const { status, handle, calls, done } = host({ file: '/opt/homebrew/bin/codex' })

  await handle({ method: 'agentUpdate', provider: 'codex' })
  await done
  assert.match(status().agentUpdate?.error?.message ?? '', /Codex here was not installed with npm/u)
  assert.deepEqual(calls.installs, [])
  assert.deepEqual(calls.restarts, [])
})

test(
  'npmUpdate installs into the prefix under the install lock, passing names as arguments',
  {
    skip: process.platform === 'win32',
  },
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'agent-update-'))
    const bin = path.join(dir, 'bin')
    const log = path.join(dir, 'npm.log')

    try {
      // A stand-in npm: records its arguments and, where flock exists, whether the lock is held.
      const fake = [
        '#!/bin/sh',
        'printf "%s\\n" "$@" > "$LOG"',
        'if command -v flock >/dev/null; then',
        '  flock -n "$HOME/.nuphos-install.lock" true && echo free >> "$LOG" || echo held >> "$LOG"',
        'fi',
        'if [ "$NPM_FAIL" = 1 ]; then',
        '  printf "npm error code E404\\nnpm error\\nnpm error A complete log of this run is in x\\n" >&2',
        '  exit 1',
        'fi',
      ].join('\n')

      mkdirSync(bin)
      writeFileSync(path.join(bin, 'npm'), fake)
      chmodSync(path.join(bin, 'npm'), 0o755)
      const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, LOG: log }

      await npmUpdate('/p $(touch "$HOME/pwned")', '@openai/codex', env)
      const lines = readFileSync(log, 'utf8').trim().split('\n')

      assert.deepEqual(lines.slice(0, 5), [
        'install',
        '-g',
        '--prefix',
        '/p $(touch "$HOME/pwned")',
        '@openai/codex@latest',
      ])
      if (lines[5]) assert.equal(lines[5], 'held')
      assert.equal(existsSync(path.join(dir, 'pwned')), false)
      await assert.rejects(npmUpdate('/p', 'opencode-ai', { ...env, NPM_FAIL: '1' }), {
        message: 'npm error code E404',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
