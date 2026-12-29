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

import { npmAged, npmUpdate } from './agent-update-npm.ts'
import { agentUpdate, npmPrefix } from './agent-update-request.ts'

const CODEX = '/home/u/.npm-global/lib/node_modules/@openai/codex/bin/codex.js'

function resolvers() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

function host(over: { file?: string | null; install?: () => Promise<void> } = {}) {
  const calls = {
    installs: [] as [string, string][],
    restarts: [] as string[],
    changes: 0,
    passed: [] as unknown[],
  }
  const { promise: done, resolve: finish } = resolvers()
  const updates = agentUpdate({
    locate: async () => (over.file === undefined ? CODEX : over.file),
    install: async (prefix, pkg) => {
      calls.installs.push([prefix, pkg])
      await over.install?.()
    },
    restart: async (provider) => calls.restarts.push(provider),
    changed: () => {
      calls.changes++
      if (!status().agentUpdate.updating) finish()
    },
    latest: async () => null,
    aged: async () => null,
  })
  const [status, handle] = updates.wrap(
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
  assert.match(status().agentUpdate.error?.message ?? '', /Codex here was not installed with npm/u)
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
      await npmUpdate('/p', '@openai/codex', env, '>1.0.0 <=1.1.0')
      assert.equal(readFileSync(log, 'utf8').split('\n')[4], '@openai/codex@>1.0.0 <=1.1.0')
      await assert.rejects(npmUpdate('/p', 'opencode-ai', { ...env, NPM_FAIL: '1' }), {
        message: 'npm error code E404',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test('an automatic update goes no further than the newest release that is 7 days old', async (t) => {
  const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000).toISOString()
  const fetched = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      'dist-tags': { latest: '1.10.0' },
      versions: {
        '1.2.0': {},
        '1.9.0': {},
        '1.9.1': { deprecated: 'broken' },
        '1.9.2-linux-x64': {},
        '1.10.0': {},
        // Published under another tag, past what `latest` offers.
        '2.0.0': {},
      },
      time: {
        '1.2.0': ago(30),
        '1.9.0': ago(8),
        '1.9.1': ago(8),
        '1.9.2-linux-x64': ago(8),
        '1.10.0': ago(6),
        '2.0.0': ago(30),
      },
    }),
  )

  assert.equal(await npmAged('cooling'), '1.9.0')
  // The registry answer is large and checks are frequent.
  assert.equal(await npmAged('cooling'), '1.9.0')
  assert.equal(fetched.mock.callCount(), 1)
})

/** A host whose one npm CLI is Codex, installed at 1.0.0 with `release` the newest old enough. */
function outdated(release: string, install: () => Promise<void> = async () => {}) {
  const prefix = mkdtempSync(path.join(tmpdir(), 'agent-auto-update-'))
  const root = path.join(prefix, 'lib', 'node_modules', '@openai', 'codex')

  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, 'package.json'), '{"version":"1.0.0"}')
  const calls = { installs: 0, restarts: 0 }
  const asked: (string | undefined)[] = []
  const updates = agentUpdate({
    locate: async (provider) => (provider === 'codex' ? path.join(root, 'bin', 'codex.js') : null),
    latest: async () => '9.0.0',
    aged: async () => release,
    install: async (_prefix, _pkg, upTo) => {
      asked.push(upTo)
      calls.installs++
      await install()
    },
    restart: async () => calls.restarts++,
    changed: () => {},
    idleRetryMs: 1,
  })

  updates.wrap(() => ({ agents: { codex: {} } }))

  return { updates, calls, root, asked }
}

test('a CLI whose version cannot be read is skipped, not fatal to the check', async () => {
  const { updates, calls, root } = outdated('1.1.0')

  writeFileSync(path.join(root, 'package.json'), '{')
  await updates.updateOutdated(async () => false)
  assert.deepEqual(calls, { installs: 0, restarts: 0 })
})

test('an automatic update takes an outdated CLI, only while no task runs', async () => {
  const { updates, calls } = outdated('1.1.0')

  await updates.updateOutdated(async () => true)
  assert.deepEqual(calls, { installs: 0, restarts: 0 })
  await updates.updateOutdated(async () => false)
  assert.deepEqual(calls, { installs: 1, restarts: 1 })

  const current = outdated('1.0.0')

  await current.updates.updateOutdated(async () => false)
  assert.equal(current.calls.installs, 0)
})

test('an automatic update installs above what is there, up to the old enough release', async () => {
  const { updates, asked, root } = outdated('1.1.0', async () => {
    writeFileSync(path.join(root, 'package.json'), '{"version":"1.1.0"}')
  })

  await updates.updateOutdated(async () => false)

  assert.deepEqual(asked, ['>1.0.0 <=1.1.0'])
  assert.deepEqual(updates.wrap(() => ({}))[0]().agentUpdate, {})
})

test('a task that starts during an automatic install keeps running: the restart waits', async () => {
  let busy = false
  let asked = 0
  const { updates, calls } = outdated('1.1.0', async () => {
    busy = true
  })

  await updates.updateOutdated(async () => {
    if (busy && ++asked === 3) busy = false
    if (asked < 3) assert.equal(calls.restarts, 0)

    return busy
  })

  assert.equal(asked, 3)
  assert.equal(calls.restarts, 1)
})

test('a release that failed to install is not tried again on its own', async () => {
  const { updates, calls } = outdated('1.1.0', async () => {
    throw new Error('EACCES')
  })

  await updates.updateOutdated(async () => false)
  await updates.updateOutdated(async () => false)

  assert.deepEqual(calls, { installs: 1, restarts: 0 })
  assert.deepEqual(updates.wrap(() => ({}))[0]().agentUpdate.error, {
    provider: 'codex',
    message: 'EACCES',
  })
})

/** Updates a Codex installed at 1.0.0, whose install leaves `installed` there. */
async function updateCodex(installed: string, latest: string | null) {
  const prefix = mkdtempSync(path.join(tmpdir(), 'agent-update-version-'))
  const root = path.join(prefix, 'lib', 'node_modules', '@openai', 'codex')
  const manifest = path.join(root, 'package.json')

  mkdirSync(root, { recursive: true })
  writeFileSync(manifest, '{"version":"1.0.0"}')
  const { promise: done, resolve: finish } = resolvers()
  const [status, handle] = agentUpdate({
    locate: async () => path.join(root, 'bin', 'codex.js'),
    // npm exits 0 whether or not it installed anything newer.
    install: async () => writeFileSync(manifest, JSON.stringify({ version: installed })),
    restart: async () => {},
    changed: () => {
      if (!status().agentUpdate.updating) finish()
    },
    latest: async () => latest,
    aged: async () => null,
  }).wrap(() => ({}))

  try {
    await handle({ method: 'agentUpdate', provider: 'codex' })
    await done

    return status().agentUpdate
  } finally {
    rmSync(prefix, { recursive: true, force: true })
  }
}

test('an update that leaves a CLI behind the newest release says why, not that it worked', async () => {
  const { error } = await updateCodex('1.0.0', '1.1.0')

  assert.match(error?.message ?? '', /Codex is still 1\.0\.0/u)
  assert.deepEqual(await updateCodex('1.1.0', '1.1.0'), {})
})

// A status read before a terminal update, or an old screen on a second device, offers Update again.
test('a CLI already on the newest release is not a failed update', async () => {
  assert.deepEqual(await updateCodex('1.0.0', '1.0.0'), {})
  assert.deepEqual(await updateCodex('1.0.0', null), {})
})

/** A host with Claude Code and Codex from npm, both outdated; installing one in `failing` fails. */
function twoOutdated(
  failing: Set<string>,
  listed: object = { agents: { 'claude-code': {}, codex: {} } },
) {
  const prefix = mkdtempSync(path.join(tmpdir(), 'agent-auto-update-two-'))
  const roots = {
    'claude-code': path.join(prefix, 'lib', 'node_modules', '@anthropic-ai', 'claude-code'),
    codex: path.join(prefix, 'lib', 'node_modules', '@openai', 'codex'),
  }

  for (const root of Object.values(roots)) {
    mkdirSync(root, { recursive: true })
    writeFileSync(path.join(root, 'package.json'), '{"version":"1.0.0"}')
  }
  const manifest = '{"version":"1.1.0"}'
  const updates = agentUpdate({
    locate: async (provider) =>
      provider === 'claude-code' || provider === 'codex'
        ? path.join(roots[provider], 'bin', 'cli.js')
        : null,
    latest: async () => '1.1.0',
    aged: async () => '1.1.0',
    install: async (_prefix, pkg) => {
      if (failing.has(pkg)) throw new Error(`EACCES ${pkg}`)
      writeFileSync(path.join(prefix, 'lib', 'node_modules', pkg, 'package.json'), manifest)
    },
    restart: async () => {},
    changed: () => {},
  })
  const [status, handle] = updates.wrap(() => listed)

  return { updates, handle, error: () => status().agentUpdate.error }
}

test('a failed automatic update stays visible when the next CLI updates', async () => {
  const { updates, error } = twoOutdated(new Set(['@anthropic-ai/claude-code']))

  await updates.updateOutdated(async () => false)

  assert.deepEqual(error(), {
    provider: 'claude-code',
    message: 'EACCES @anthropic-ai/claude-code',
  })
})

test('two failed updates are both reported, until each CLI is updated again', async () => {
  const failing = new Set(['@anthropic-ai/claude-code', '@openai/codex'])
  const { updates, handle, error } = twoOutdated(failing)
  const settled = () => new Promise((resolve) => setImmediate(resolve))

  await updates.updateOutdated(async () => false)
  assert.deepEqual(error(), {
    provider: 'codex',
    message: 'Codex: EACCES @openai/codex\nClaude Code: EACCES @anthropic-ai/claude-code',
  })

  failing.clear()
  await handle({ method: 'agentUpdate', provider: 'codex' })
  await settled()
  assert.deepEqual(error(), {
    provider: 'claude-code',
    message: 'EACCES @anthropic-ai/claude-code',
  })
  await handle({ method: 'agentUpdate', provider: 'claude-code' })
  await settled()
  assert.equal(error(), undefined)
})

test('an automatic update leaves a CLI this computer does not list alone', async () => {
  const failing = new Set(['@anthropic-ai/claude-code', '@openai/codex'])
  const { updates, error } = twoOutdated(failing, { agents: { 'claude-code': {} } })

  await updates.updateOutdated(async () => false)

  assert.deepEqual(error(), {
    provider: 'claude-code',
    message: 'EACCES @anthropic-ai/claude-code',
  })
})

test('a CLI only an added agent runs is listed too', async () => {
  const listed = { agents: {}, instances: [{ provider: 'codex' }] }
  const { updates, error } = twoOutdated(new Set(['@openai/codex']), listed)

  await updates.updateOutdated(async () => false)

  assert.deepEqual(error(), { provider: 'codex', message: 'EACCES @openai/codex' })
})

test('the error names a CLI the computer still lists, to show on its card', async () => {
  const failing = new Set(['@anthropic-ai/claude-code', '@openai/codex'])
  const agents: Record<string, object> = { 'claude-code': {}, codex: {} }
  const { updates, error } = twoOutdated(failing, { agents })

  await updates.updateOutdated(async () => false)
  delete agents.codex

  assert.equal(error()?.provider, 'claude-code')
})
