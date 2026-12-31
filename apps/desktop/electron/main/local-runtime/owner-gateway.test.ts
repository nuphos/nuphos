import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { deleteAgentCredentials } from './agent-credentials.ts'
import { prepareAgentHome } from './agent-home.ts'
import { withHostProvider } from './host-provider.ts'
import { withOwnerGateway } from './owner-gateway.ts'

import type { LocalRuntimeControllerDeps } from './controller-types.ts'

/** A terminal ~/.claude with `env`, a Nuphos user dir, and deps recording what each start gets. */
function setup(
  t: { after: (fn: () => void) => void },
  env: Record<string, string>,
  ownerEnv: NodeJS.ProcessEnv = {},
) {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-gateway-'))
  const terminal = path.join(dir, '.claude')
  const owner = { ...ownerEnv, HOME: dir }
  const userDir = path.join(dir, 'user')
  const started: (Record<string, string> | undefined)[] = []
  const settings = path.join(terminal, 'settings.json')
  const base = {
    probeCli: async () => ({ installed: true as const, path: '/bin/claude', loggedIn: false }),
    createProcess: () => ({
      start: async (o: { secretEnv?: Record<string, string> }) => void started.push(o.secretEnv),
      stop: async () => {},
      onExit: () => {},
    }),
  } as unknown as LocalRuntimeControllerDeps
  // As `nuphos agent` wraps them; without provider variables the host provider adds nothing.
  const deps = withHostProvider(owner, withOwnerGateway(base, owner), () => {})

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(terminal)
  writeFileSync(settings, JSON.stringify({ hooks: {}, env }))
  const home = prepareAgentHome('claude-code', userDir, path.join(dir, 'ws'), owner) as string
  const start = (provider = 'claude-code') =>
    deps.createProcess().start({ provider, agentHome: home, env: {} } as never)
  const probe = () => deps.probeCli('claude-code', {}, home)

  return { dir, home, settings, started, start, probe }
}

const gw = { ANTHROPIC_BASE_URL: 'http://gw', ANTHROPIC_AUTH_TOKEN: 'old', ANTHROPIC_MODEL: 'm' }

test('the terminal’s gateway reaches the agent as process env and is never written to its home', async (t) => {
  const f = setup(t, { ...gw, DISABLE_TELEMETRY: '1' })

  await f.start()
  assert.deepEqual(f.started[0], gw)
  const on = await f.probe()

  assert.ok(on.installed)
  assert.equal(on.loggedIn, true)
  assert.doesNotMatch(
    readFileSync(path.join(f.home, 'settings.json'), 'utf8'),
    /ANTHROPIC|http:\/\/gw/u,
  )
})

test('an account token’s environment is never mixed with a terminal gateway or an own key', async (t) => {
  const account = {
    CLAUDE_CODE_OAUTH_TOKEN: 'account',
    ANTHROPIC_BASE_URL: 'http://env',
    ANTHROPIC_MODEL: 'env-model',
  }
  const signedIn = { installed: true, path: '/bin/claude', loggedIn: true }

  // Without a terminal gateway the environment is used, whole.
  const alone = setup(t, {}, account)

  await alone.start()
  assert.deepEqual(alone.started[0], account)
  assert.deepEqual(await alone.probe(), { ...signedIn, customProvider: 'env' })

  // The terminal's, with or without an address of its own, is used whole and not named an account.
  for (const terminal of [gw, { ANTHROPIC_AUTH_TOKEN: 'old' }]) {
    const f = setup(t, terminal, account)

    await f.start()
    assert.deepEqual(f.started[0], terminal)
    assert.deepEqual(await f.probe(), signedIn)
  }

  // A key typed in Nuphos is read from the agent's own settings, so nothing is added to it.
  const typed = setup(t, gw, account)

  writeFileSync(
    path.join(typed.home, 'settings.json'),
    JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-typed' } }),
  )
  await typed.start()
  assert.equal(typed.started[0], undefined)
})

test('a rotated or removed terminal token is followed at the next start', async (t) => {
  const f = setup(t, gw)

  writeFileSync(f.settings, JSON.stringify({ env: { ...gw, ANTHROPIC_AUTH_TOKEN: 'new' } }))
  await f.start()
  assert.equal(f.started[0]?.ANTHROPIC_AUTH_TOKEN, 'new')
  writeFileSync(f.settings, JSON.stringify({ env: {} }))
  await f.start()
  assert.equal(f.started[1], undefined)
  const off = await f.probe()

  assert.ok(off.installed)
  assert.equal(off.loggedIn, false)
})

test('an address without a key, another agent, an operator’s variables and a sign-out take nothing', async (t) => {
  const f = setup(t, { ANTHROPIC_BASE_URL: 'http://gw' })

  await f.start()
  assert.equal(f.started[0], undefined)
  writeFileSync(f.settings, JSON.stringify({ env: gw }))
  await f.start('codex')
  assert.equal(f.started[1], undefined)
  deleteAgentCredentials('claude-code', f.home)
  await f.start()
  assert.equal(f.started[2], undefined)

  const g = setup(t, gw)
  const operator = withOwnerGateway(
    {
      probeCli: async () => ({ installed: true, path: '/c', loggedIn: false }),
      createProcess: () => ({
        start: async (o: { secretEnv?: Record<string, string> }) =>
          void g.started.push(o.secretEnv),
        stop: async () => {},
        onExit: () => {},
      }),
    } as unknown as LocalRuntimeControllerDeps,
    { HOME: g.dir, ANTHROPIC_API_KEY: 'operator' },
  )

  await operator.createProcess().start({ provider: 'claude-code', agentHome: g.home } as never)
  assert.equal(g.started.at(-1), undefined)
})

test('a key typed in Nuphos stays in its home across a restart and is used alone, with or without a terminal gateway', async (t) => {
  for (const env of [gw, {}]) {
    const f = setup(t, env)

    writeFileSync(
      path.join(f.home, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-typed' } }),
    )
    const again = prepareAgentHome(
      'claude-code',
      path.join(f.dir, 'user'),
      path.join(f.dir, 'ws'),
      {
        HOME: f.dir,
      },
    )

    assert.equal(again, f.home)
    f.started.length = 0
    await f.start()
    assert.equal(f.started[0], undefined)
    assert.match(readFileSync(path.join(f.home, 'settings.json'), 'utf8'), /sk-ant-typed/u)
  }
})
