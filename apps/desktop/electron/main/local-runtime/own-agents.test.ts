import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { prepareAgentHome } from './agent-home.ts'
import { LocalRuntimeController } from './controller.ts'
import { remoteCustomAgent } from './custom-agent-request.ts'
import { readCustomAgent, saveCustomAgent, withCustomAgentStatus } from './custom-agent.ts'
import { localProviders } from './custom-provider-local.ts'
import { ownsMachine } from './device-credential.ts'
import { withHostProvider } from './host-provider.ts'
import { readOwnAgents, writeOwnAgents } from './own-agents.ts'

import type { LocalRuntimeControllerDeps } from './controller-types.ts'
import type { KeyStore } from './custom-provider.ts'

// A computer whose own agents are signed in: Claude in its own home, Codex through the
// link to the computer user's ~/.codex/auth.json. OpenCode is installed and, as OpenCode
// does with no provider, reports itself signed in.
function box(
  t: { after: (fn: () => void) => void },
  ownsMachine: boolean,
  wrap = (deps: LocalRuntimeControllerDeps) => deps,
) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-own-agents-'))
  const owner = path.join(root, 'home', '.codex')
  const env = { PATH: '/mock', HOME: path.join(root, 'home') }
  const claudeLogin = path.join(root, 'users', 'alice', 'claude-home', '.credentials.json')
  let stops = 0
  // Whether Claude's login was there as each agent process started.
  const startedSignedIn: boolean[] = []
  // A stop, or a model read, waits on these while they are set.
  const hold: { stop?: Promise<void>; probe?: Promise<void> } = {}

  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(owner, { recursive: true })
  writeFileSync(path.join(owner, 'auth.json'), '{}')
  mkdirSync(path.dirname(claudeLogin), { recursive: true })
  writeFileSync(claudeLogin, '{}')
  const adapter = { entry: '/mock/adapter', bridge: '/mock/bridge', version: '1' }
  const deps: LocalRuntimeControllerDeps = {
    ownsMachine,
    bundle: () => ({
      root: '/mock',
      openab: '/mock/openab',
      adapters: { codex: adapter, 'claude-code': adapter, opencode: adapter, custom: adapter },
    }),
    dataDir: () => root,
    nodeExecPath: '/mock/node',
    backendUrl: 'https://example.test',
    userEnv: async () => env,
    // Signed in when the CLI's login file is there (a dangling link is not).
    probeCli: async (provider, _env, home) => ({
      installed: true,
      loggedIn:
        provider === 'opencode' ||
        Boolean(
          home &&
          existsSync(path.join(home, provider === 'codex' ? 'auth.json' : '.credentials.json')),
        ),
      path: `/mock/${provider}`,
    }),
    readUsage: async () => undefined,
    readCliCache: () => ({}),
    writeCliCache() {},
    prepareAgentHome,
    registerDevice: async () => {},
    probeModels: async ({ provider }) => {
      // A read runs the agent's CLI, which can save its refreshed login as it exits.
      if (hold.probe && provider === 'claude-code') {
        await hold.probe
        writeFileSync(claudeLogin, '{}')
      }

      return { models: [], defaultModel: '', controls: {} }
    },
    createProcess: () => ({
      start: async () => {
        startedSignedIn.push(existsSync(claudeLogin))

        return { port: 1, authKey: 'mock', controlKey: 'mock' }
      },
      stop: async () => {
        await hold.stop
        stops += 1
      },
      onExit: () => () => {},
    }),
    createTunnel: () => ({ start() {}, stop() {}, sendStatus() {}, reconnectNow() {} }),
  }
  const start = async () => {
    const controller = new LocalRuntimeController(wrap(deps))

    t.after(() => controller.shutdown())
    await controller.setUser('alice')

    return controller
  }
  // Grok Build and OpenCode, never signed in here, stay out of the comparisons.
  const signedIn = (controller: LocalRuntimeController) =>
    Object.fromEntries(
      Object.entries(controller.state().agents)
        .filter(([provider]) => provider === 'claude-code' || provider === 'codex')
        .map(([provider, agent]) => [
          provider,
          agent.cli?.installed === true && agent.cli.loggedIn,
        ]),
    )

  // The agents the computer lists; the others are only read, for the app to offer.
  const listed = (controller: LocalRuntimeController) =>
    Object.entries(controller.state().agents)
      .filter(([, agent]) => agent.adopted)
      .map(([provider]) => provider)
  // The agents it reports to Nuphos: listed ones only.
  const reported = (controller: LocalRuntimeController) => Object.keys(controller.status().agents)

  return {
    start,
    signedIn,
    listed,
    reported,
    root,
    owner,
    claudeHome: path.dirname(claudeLogin),
    claudeLogin,
    stops: () => stops,
    startedSignedIn,
    hold,
  }
}

/** openab's session map after a conversation. */
const SESSIONS = '{"acp:thread":"session"}'

test('a Box removes its own agents for good, also across a restart', async (t) => {
  const joined = {
    apiUrl: 'https://x',
    userId: 'alice',
    deviceId: 'b',
    credential: 'c',
    box: true as const,
  }
  const { start, signedIn, listed, reported, owner } = box(t, ownsMachine(joined))
  const controller = await start()

  assert.deepEqual(signedIn(controller), { 'claude-code': true, codex: true })
  assert.deepEqual(reported(controller), ['claude-code', 'codex', 'opencode'])
  assert.deepEqual(controller.status().agentInventory, ['claude-code', 'codex', 'opencode'])
  for (const provider of ['claude-code', 'codex', 'opencode'])
    assert.deepEqual(await controller.instanceRequest({ method: 'remove', provider }), {})
  assert.deepEqual(listed(controller), [])
  assert.deepEqual(reported(controller), [])
  assert.deepEqual(signedIn(controller), { 'claude-code': false, codex: false })
  // A Box's Codex login, which the home linked to, is Nuphos's: it goes too.
  assert.equal(existsSync(path.join(owner, 'auth.json')), false)
  await controller.shutdown()
  assert.deepEqual(listed(await start()), [])
})

test('no status sent while an agent is removed still lists it', async (t) => {
  const sent: (string[] | undefined)[] = []
  const { start } = box(t, false, (deps) => ({
    ...deps,
    createTunnel: (...args) => ({
      ...deps.createTunnel(...args),
      sendStatus: () => {
        sent.push(args[1]().agentInventory)
      },
    }),
  }))
  const controller = await start()

  sent.length = 0
  await controller.instanceRequest({ method: 'remove', provider: 'codex' })
  assert.ok(sent.length > 0)
  assert.deepEqual(
    sent.filter((inventory) => inventory?.includes('codex')),
    [],
  )
})

test('a person’s computer removes its own agents for good and keeps its CLI logins', async (t) => {
  // Joined with a token of its own, it holds a credential, but the backend never said Box.
  const joined = {
    apiUrl: 'https://example.test',
    userId: 'alice',
    deviceId: 'mac',
    credential: 'nbx_x',
  }
  const { start, signedIn, listed, reported, owner } = box(t, ownsMachine(joined))
  const controller = await start()

  assert.deepEqual(listed(controller), ['claude-code', 'codex'])
  for (const provider of ['claude-code', 'codex'])
    assert.deepEqual(await controller.instanceRequest({ method: 'remove', provider }), {})
  assert.deepEqual(listed(controller), [])
  // The computer's own Codex login stays, so the app can offer it again.
  assert.equal(existsSync(path.join(owner, 'auth.json')), true)
  assert.equal(signedIn(controller).codex, true)
  assert.equal(controller.state().agents.codex.adopted, false)
  // Still gone after the next check, and after a restart.
  await controller.refresh(true)
  assert.deepEqual(listed(controller), [])
  assert.deepEqual(reported(controller), [])
  await controller.shutdown()
  const restarted = await start()

  assert.deepEqual(listed(restarted), [])
  // Using the computer's sign-in lists it again, under the same provider key.
  assert.deepEqual(await restarted.instanceRequest({ method: 'adopt', provider: 'codex' }), {})
  assert.deepEqual(listed(restarted), ['codex'])
  assert.deepEqual(reported(restarted), ['codex'])
  assert.notEqual(restarted.runtime('codex'), null)
  // Claude's own login was in the home it removed: nothing to use.
  await assert.rejects(
    restarted.instanceRequest({ method: 'adopt', provider: 'claude-code' }),
    /not signed in yet/u,
  )
  assert.deepEqual(listed(restarted), ['codex'])
})

test('the first start lists the agents signed in here or used before, and OpenCode only if used or set up', async (t) => {
  const { start, listed, root } = box(t, false)
  const used = (provider: string, sessions = SESSIONS) => {
    const map = path.join(root, 'users', 'alice', `openab-home-${provider}`, '.openab')

    mkdirSync(map, { recursive: true })
    writeFileSync(path.join(map, 'thread_map.json'), sessions)
  }

  // Grok Build is signed out but was used: its conversations keep their runtime. An older host
  // left an empty session map for Antigravity, which nobody used, when it stopped.
  used('grok')
  used('antigravity', '{}')
  const controller = await start()

  assert.deepEqual(listed(controller), ['claude-code', 'codex', 'grok'])
  assert.equal(controller.state().agents.opencode.adopted, false)
  await controller.shutdown()
  // Decided once: OpenCode used later is not listed by itself.
  used('opencode')
  assert.deepEqual(listed(await start()), ['claude-code', 'codex', 'grok'])
})

test('an OpenCode used before the upgrade stays listed', async (t) => {
  const { start, listed, root } = box(t, false)
  const map = path.join(root, 'users', 'alice', 'openab-home-opencode', '.openab')

  mkdirSync(map, { recursive: true })
  writeFileSync(path.join(map, 'thread_map.json'), SESSIONS)
  assert.deepEqual(listed(await start()), ['claude-code', 'codex', 'opencode'])
})

test('a Box lists its OpenCode, also without a gifted model', async (t) => {
  const { start, listed } = box(t, true)

  // A deployment without an OpenRouter key writes no config (box-openrouter.ts).
  assert.deepEqual(listed(await start()), ['claude-code', 'codex', 'opencode'])
})

test('a Box does not list again the agents it removed before the upgrade', async (t) => {
  const { start, listed, root, owner, claudeLogin } = box(t, true)

  // The old removal deleted the logins but left the sessions behind.
  rmSync(path.join(owner, 'auth.json'))
  rmSync(claudeLogin)
  for (const provider of ['claude-code', 'codex']) {
    const map = path.join(root, 'users', 'alice', `openab-home-${provider}`, '.openab')

    mkdirSync(map, { recursive: true })
    writeFileSync(path.join(map, 'thread_map.json'), SESSIONS)
  }
  assert.deepEqual(listed(await start()), ['opencode'])
})

test('a person’s computer lists the OpenCode Nuphos set up for it', async (t) => {
  const { start, listed, root } = box(t, false)
  // Where a custom provider's config goes (custom-provider-opencode.ts).
  const config = path.join(root, 'users', 'alice', 'opencode-home', '.config', 'opencode')

  mkdirSync(config, { recursive: true })
  writeFileSync(path.join(config, 'opencode.json'), '{"model":"openrouter/x"}')
  assert.deepEqual(listed(await start()), ['claude-code', 'codex', 'opencode'])
})

// Every conversation closed, or never one: the empty map alone would drop a signed-in OpenCode.
for (const [version, signIn] of Object.entries({
  '1.x': (data: string) =>
    writeFileSync(path.join(data, 'auth.json'), '{\n  "openrouter": { "type": "api" }\n}'),
  '2.x': (data: string) => {
    const db = new DatabaseSync(path.join(data, 'opencode.db'))

    db.exec('create table credential (id text, integration_id text)')
    db.exec("insert into credential values ('cred_1', 'openrouter')")
    db.close()
  },
}))
  test(`a person’s computer lists an OpenCode ${version} with a stored login`, async (t) => {
    const { start, listed, root } = box(t, false)
    const data = path.join(root, 'users', 'alice', 'opencode-home', '.local', 'share', 'opencode')

    mkdirSync(data, { recursive: true })
    signIn(data)
    assert.deepEqual(listed(await start()), ['claude-code', 'codex', 'opencode'])
  })

test('a kept list is the one the host goes by', async (t) => {
  const { start, listed, root } = box(t, true)

  mkdirSync(path.join(root, 'users', 'alice'), { recursive: true })
  writeFileSync(path.join(root, 'users', 'alice', 'agents.json'), '{"agents":["opencode"]}')
  assert.deepEqual(listed(await start()), ['opencode'])
})

test('a finished sign-in of an agent is checked at once, not at the next poll', async (t) => {
  const { start, signedIn, owner } = box(t, false)

  rmSync(path.join(owner, 'auth.json'))
  const controller = await start()

  assert.equal(signedIn(controller).codex, false)
  // The sign-in writes the login; the host only learns of it from the commit.
  writeFileSync(path.join(owner, 'auth.json'), '{}')
  assert.deepEqual(await controller.instanceRequest({ method: 'commit', provider: 'codex' }), {})
  assert.equal(signedIn(controller).codex, true)
  await assert.rejects(
    controller.instanceRequest({ method: 'commit', provider: '../x' }),
    /Invalid runtime provider/u,
  )
})

test('removing names a known provider', async (t) => {
  const { start } = box(t, true)
  const controller = await start()

  await assert.rejects(
    controller.instanceRequest({ method: 'remove', provider: '../x' }),
    /Invalid runtime provider/u,
  )
})

test('removing an agent deletes its home, token file included, and its sessions', async (t) => {
  const { start, listed, root } = box(t, false)
  const user = path.join(root, 'users', 'alice')
  const token = path.join(
    user,
    'antigravity-home',
    '.gemini/antigravity-cli/antigravity-oauth-token',
  )
  const sessions = path.join(user, 'openab-home-antigravity', '.openab', 'thread_map.json')

  mkdirSync(path.dirname(token), { recursive: true })
  writeFileSync(token, 'token')
  mkdirSync(path.dirname(sessions), { recursive: true })
  writeFileSync(sessions, SESSIONS)
  const controller = await start()

  assert.equal(listed(controller).includes('antigravity'), true) // used before
  assert.deepEqual(
    await controller.instanceRequest({ method: 'remove', provider: 'antigravity' }),
    {},
  )
  assert.equal(existsSync(token), false)
  assert.equal(existsSync(sessions), false)
  assert.equal(listed(controller).includes('antigravity'), false)
})

test('a Box resets an agent: it is stopped and its logins go, its sessions stay', async (t) => {
  const { start, signedIn, owner, claudeHome, stops } = box(t, true)
  const session = path.join(claudeHome, 'projects', 'work', 'session.jsonl')
  const controller = await start()

  mkdirSync(path.dirname(session), { recursive: true })
  writeFileSync(session, '{}\n')
  writeFileSync(path.join(owner, 'config.toml'), '')
  const before = stops()

  for (const provider of ['claude-code', 'codex'])
    assert.deepEqual(await controller.instanceRequest({ method: 'reset', provider }), {})
  assert.equal(stops() - before, 2)
  assert.deepEqual(signedIn(controller), { 'claude-code': false, codex: false })
  assert.equal(existsSync(path.join(owner, 'auth.json')), false)
  assert.equal(existsSync(path.join(owner, 'config.toml')), true)
  assert.equal(existsSync(session), true)
  assert.equal(existsSync(path.join(claudeHome, 'settings.json')), true)
  await controller.shutdown()
  const restarted = await start()

  assert.deepEqual(signedIn(restarted), { 'claude-code': false, codex: false })
  assert.deepEqual(
    await restarted.instanceRequest({ method: 'reset', provider: 'antigravity' }),
    {},
  )
})

test('a person’s computer resets its own Codex without touching the computer’s login', async (t) => {
  const { start, owner } = box(t, false)
  const controller = await start()

  assert.deepEqual(await controller.instanceRequest({ method: 'reset', provider: 'codex' }), {})
  assert.equal(existsSync(path.join(owner, 'auth.json')), true)
})

/** A promise and the function that settles it. */
function gate() {
  let open = () => {}
  const until = new Promise<void>((resolve) => {
    open = resolve
  })

  return { until, open }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

test('an agent shut down during its reset stays stopped', async (t) => {
  const { start, startedSignedIn, hold } = box(t, true)
  const controller = await start()
  const stop = gate()

  hold.stop = stop.until
  const reset = controller.instanceRequest({ method: 'reset', provider: 'claude-code' })

  await tick()
  const shutdown = controller.shutdown()

  startedSignedIn.length = 0
  hold.stop = undefined
  stop.open()
  await Promise.all([reset, shutdown])
  await tick()
  assert.deepEqual(startedSignedIn, [])
})

test('a refresh during a reset starts the agent only once its login is gone', async (t) => {
  const { start, signedIn, startedSignedIn, hold } = box(t, true)
  const controller = await start()
  const stop = gate()

  hold.stop = stop.until
  startedSignedIn.length = 0
  const reset = controller.instanceRequest({ method: 'reset', provider: 'claude-code' })

  await tick()
  const refreshed = controller.refresh()

  await tick()
  hold.stop = undefined
  stop.open()
  assert.deepEqual(await reset, {})
  await refreshed
  assert.equal(startedSignedIn.includes(true), false)
  assert.equal(signedIn(controller)['claude-code'], false)
})

test('a reset waits for a running model read, which can save the login again', async (t) => {
  const { hold, start, claudeLogin } = box(t, true)
  const probe = gate()

  hold.probe = probe.until
  const controller = await start()
  const reset = controller.instanceRequest({ method: 'reset', provider: 'claude-code' })

  await tick()
  probe.open()
  assert.deepEqual(await reset, {})
  await tick()
  assert.equal(existsSync(claudeLogin), false)
})

test('a reset fails while a key from the computer keeps the agent signed in', async (t) => {
  const { start, claudeLogin } = box(t, true, (deps) =>
    withHostProvider({ ANTHROPIC_API_KEY: 'k' }, deps, () => {}),
  )
  const controller = await start()

  await assert.rejects(
    controller.instanceRequest({ method: 'reset', provider: 'claude-code' }),
    /still signed in/u,
  )
  // Its own login goes all the same.
  assert.equal(existsSync(claudeLogin), false)
})

test('a saved custom ACP is listed, and removing it removes its runtime', async (t) => {
  const { start, listed, reported, root } = box(t, false, (deps) => ({
    ...deps,
    probeCli: withCustomAgentStatus(deps.probeCli),
  }))
  const controller = await start()
  const { setAgent } = localProviders(
    () => root,
    {} as KeyStore,
    () => controller,
  )

  await setAgent({ command: process.execPath })
  assert.equal(listed(controller).includes('custom'), true, 'a saved custom ACP is not listed')
  // Saving does not wait for the program to start.
  await controller.refresh(true, ['custom'])
  assert.equal(reported(controller).includes('custom'), true)
  await setAgent(null)
  assert.equal(listed(controller).includes('custom'), false)
  assert.equal(reported(controller).includes('custom'), false)
  // A program this computer cannot run is named, and not saved.
  await assert.rejects(setAgent({ command: path.join(root, 'missing') }), /can’t run .*missing/u)
  assert.equal(listed(controller).includes('custom'), false)
})

test('a custom ACP from another device is added once allowed, never replaced, and names nothing', async (t) => {
  const { start, listed, root } = box(t, false, (deps) => ({
    ...deps,
    probeCli: withCustomAgentStatus(deps.probeCli),
  }))
  const controller = await start()
  const home = path.join(root, 'users', 'alice')
  const told: string[] = []
  const passed: unknown[] = []
  const remote = remoteCustomAgent(
    () => root,
    () => controller,
    { switched: [() => told.push('switched')], added: () => told.push('added') },
  )
  const [status, instances] = remote.wrap(
    () => ({ agents: {} }),
    (request) => {
      passed.push(request)

      return Promise.resolve('passed')
    },
  )
  const agent = { command: process.execPath, args: ['--acp'], env: { MY_KEY: 'secret-value' } }
  const add = (value: unknown) => instances?.({ method: 'setCustomAgent', agent: value })
  const remove = () => controller.instanceRequest({ method: 'remove', provider: 'custom' })

  assert.deepEqual(status(), { agents: {} })
  await assert.rejects(async () => add(agent), /turned off/u)
  assert.equal(readCustomAgent(home), null)
  remote.allow(true)
  assert.deepEqual(told, ['switched'])
  assert.deepEqual(status(), { agents: {}, customAgentRemote: true })
  // Missing, run through a shell, or a folder.
  for (const command of [path.join(root, 'secret-missing'), path.join(root, 'secret.cmd'), root]) {
    if (command.endsWith('.cmd')) writeFileSync(command, '', { mode: 0o755 })
    await assert.rejects(async () => add({ ...agent, command }), {
      message: 'This computer can’t run that program.',
    })
  }
  for (const env of [
    { KEY: 'secret-value'.repeat(2_000) },
    Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`K${String(i)}`, 'secret-value'])),
  ])
    await assert.rejects(async () => add({ ...agent, env }), {
      message: 'The program, arguments and environment are too long.',
    })
  await assert.rejects(
    async () => add({ ...agent, env: { KEY: 'secret-value\0' } }),
    (error: Error) => /null character/u.test(error.message) && !error.message.includes('secret'),
  )
  assert.equal(readCustomAgent(home), null)
  // Two at once: one is saved, whole, and the other is refused.
  const other = { command: process.execPath, args: ['--other'], env: {} }
  const both = await Promise.allSettled([add(agent), add(other)])

  assert.deepEqual(
    both.map(({ status }) => status),
    ['fulfilled', 'rejected'],
  )
  assert.equal(listed(controller).includes('custom'), true)
  assert.deepEqual(told, ['switched', 'added'])
  await assert.rejects(async () => add({ command: '/bin/sh' }), /already has/u)
  assert.deepEqual(readCustomAgent(home), agent)
  // Removed from another device too, its program goes with it, so another can be added.
  await remove()
  assert.equal(readCustomAgent(home), null)
  await add(agent)
  await remove()
  remote.allow(false)
  assert.deepEqual(status(), { agents: {} })
  await assert.rejects(async () => add(agent), /turned off/u)
  assert.equal(await instances?.({ method: 'list' }), 'passed')
  assert.deepEqual(passed, [{ method: 'list' }])
})

/** The remote requests of a computer whose own agents answer with `adopt`, turned on. */
function remoteFor(root: string, adopt: () => Promise<unknown>, userId = () => 'alice') {
  const controller = {
    state: () => ({ userId: userId() }),
    instanceRequest: adopt,
  } as unknown as LocalRuntimeController
  const remote = remoteCustomAgent(
    () => root,
    () => controller,
    { added: () => undefined },
  )

  remote.allow(true)
  const [status, instances] = remote.wrap(
    () => ({}),
    () => Promise.resolve(),
  )
  const add = async () =>
    instances?.({ method: 'setCustomAgent', agent: { command: process.execPath } })

  return { status, add, home: path.join(root, 'users', 'alice') }
}

test('a custom ACP from another device that cannot be listed leaves nothing, so a retry works', async (t) => {
  const { root } = box(t, false)
  let fails = true
  const { add, home } = remoteFor(root, () =>
    fails ? Promise.reject(new Error(`failed at ${root}`)) : Promise.resolve(),
  )

  await assert.rejects(add, { message: 'This computer could not add the Custom ACP.' })
  assert.equal(existsSync(path.join(home, 'custom-agent.json')), false)
  fails = false
  await add()
  assert.equal(readCustomAgent(home)?.command, process.execPath)
})

test('a custom ACP from another device never writes over a file or through a link', async (t) => {
  const { root } = box(t, false)
  const { add, home } = remoteFor(root, () => Promise.resolve())
  const file = path.join(home, 'custom-agent.json')
  const target = path.join(root, 'target')

  // One it cannot read may still be the owner's.
  writeFileSync(file, '{ broken')
  await assert.rejects(add, /already has/u)
  assert.equal(readFileSync(file, 'utf8'), '{ broken')
  rmSync(file)
  for (const text of ['kept', null]) {
    rmSync(target, { force: true })
    if (text !== null) writeFileSync(target, text)
    rmSync(file, { force: true })
    symlinkSync(target, file)
    await assert.rejects(add, /already has/u)
    assert.equal(existsSync(target) ? readFileSync(target, 'utf8') : null, text)
  }
})

test('a custom ACP is added only to the account its tunnel is for', async (t) => {
  const { root } = box(t, false)
  let userId = 'alice'
  const { add, status, home } = remoteFor(
    root,
    () => Promise.resolve(),
    () => userId,
  )

  userId = 'bob'
  assert.deepEqual(status(), { customAgentRemote: true })
  await assert.rejects(add, /signed-in user changed/u)
  assert.equal(readCustomAgent(home), null)
  assert.equal(readCustomAgent(path.join(root, 'users', 'bob')), null)
})

test('adding a custom ACP does not wait for its program to start', async (t) => {
  let started: (() => void) | undefined
  const sent: boolean[] = []
  const { start, listed, root } = box(t, false, (deps) => ({
    ...deps,
    probeCli: withCustomAgentStatus(deps.probeCli),
    createTunnel: (runtime, status, ...rest) => ({
      ...deps.createTunnel(runtime, status, ...rest),
      sendStatus: () => sent.push(status().agentInventory?.includes('custom') === true),
    }),
    createProcess: () => ({
      ...deps.createProcess(),
      start: (options) =>
        options.provider === 'custom'
          ? new Promise((_resolve, reject) => {
              started = () => reject(new Error('too late'))
            })
          : deps.createProcess().start(options),
    }),
  }))
  const controller = await start()

  saveCustomAgent(path.join(root, 'users', 'alice'), { command: process.execPath })
  await controller.instanceRequest({ method: 'adopt', provider: 'custom' })
  assert.equal(listed(controller).includes('custom'), true)
  // Reported before the answer, so its removal, even while it starts, is a change to report.
  assert.equal(sent.at(-1), true)
  await controller.instanceRequest({ method: 'remove', provider: 'custom' })
  assert.equal(sent.at(-1), false)
  started?.()
})

// nuphos/nuphos#8737: `nuphos agent` set up first, given its model provider afterwards.
for (const [provider, variables] of [
  ['codex', { OPENAI_API_KEY: 'k' }],
  ['claude-code', { ANTHROPIC_API_KEY: 'k' }],
  ['claude-code', { CLAUDE_CODE_OAUTH_TOKEN: 'k' }],
] as const) {
  test(`${Object.keys(variables)[0]} set after the first start lists ${provider}, until it is removed`, async (t) => {
    const env: NodeJS.ProcessEnv = {}
    const { start, listed, root, owner, claudeLogin } = box(t, false, (deps) =>
      withHostProvider(env, deps, () => {}),
    )

    rmSync(path.join(owner, 'auth.json'))
    rmSync(claudeLogin)
    const first = await start()

    assert.deepEqual(listed(first), [])
    await first.shutdown()
    Object.assign(env, variables)
    const second = await start()

    assert.deepEqual(listed(second), [provider])
    assert.deepEqual(await second.instanceRequest({ method: 'remove', provider }), {})
    await second.shutdown()
    const third = await start()

    assert.deepEqual(listed(third), [])
    // Listed again by choice, it is no longer held as removed.
    assert.deepEqual(await third.instanceRequest({ method: 'adopt', provider }), {})
    await third.shutdown()
    assert.deepEqual(listed(await start()), [provider])
    assert.deepEqual(readOwnAgents(path.join(root, 'users', 'alice')), {
      agents: [provider],
      removed: [],
    })
  })
}

test('a removal is still held after a later start saves the list again', async (t) => {
  const { start, listed, owner, claudeLogin } = box(t, false, (deps) =>
    withHostProvider({ OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k' }, deps, () => {}),
  )

  rmSync(path.join(owner, 'auth.json'))
  rmSync(claudeLogin)
  for (const provider of ['codex', 'claude-code']) {
    const controller = await start()

    await controller.instanceRequest({ method: 'remove', provider })
    await controller.shutdown()
  }

  assert.deepEqual(listed(await start()), [])
})

for (const method of ['remove', 'adopt'] as const)
  test(`a ${method} still pending at a user switch leaves the next user's list alone`, async (t) => {
    let held: Promise<void> | undefined
    const { start, root } = box(t, false, (deps) => ({
      ...deps,
      // Holds the next call only.
      userEnv: async () => {
        const wait = held

        held = undefined
        await wait

        return deps.userEnv()
      },
    }))
    const lists = (user: string) => readOwnAgents(path.join(root, 'users', user))

    writeOwnAgents(path.join(root, 'users', 'alice'), ['codex'])
    writeOwnAgents(path.join(root, 'users', 'bob'), ['claude-code'])
    const controller = await start()
    let release = () => {}

    held = new Promise((resolve) => {
      release = resolve
    })
    const request = controller.instanceRequest({ method, provider: 'codex' })
    const switched = controller.setUser('bob')

    // Long enough for the switch to finish, if nothing makes it wait for the request.
    await Promise.race([switched, new Promise((done) => setTimeout(done, 100))])
    release()
    await Promise.allSettled([request, switched])

    assert.deepEqual(lists('bob'), { agents: ['claude-code'], removed: [] })
    assert.deepEqual(
      lists('alice'),
      method === 'remove' ? { agents: [], removed: ['codex'] } : { agents: ['codex'], removed: [] },
    )
    await controller.instanceRequest({ method: 'reset', provider: 'claude-code' })
    assert.deepEqual(Object.keys(controller.status().agents), ['claude-code'])
  })

for (const stuck of ['stop', 'check'] as const)
  test(`removing an agent added back during a removal's ${stuck} removes it again`, async (t) => {
    let held: Promise<void> | undefined
    const { start, root, hold } = box(t, false, (deps) => ({
      ...deps,
      // Holds the next check only.
      probeCli: async (...args) => {
        const wait = held

        held = undefined
        await wait

        return deps.probeCli(...args)
      },
    }))
    const dir = path.join(root, 'users', 'alice')

    writeOwnAgents(dir, ['codex'])
    const controller = await start()
    const request = (method: 'remove' | 'adopt') =>
      controller.instanceRequest({ method, provider: 'codex' })
    const { until, open } = gate()

    if (stuck === 'stop') hold.stop = until
    else held = until
    const reached = async (state: () => boolean | undefined) => {
      while (!state()) await tick()
    }
    const first = request('remove')

    if (stuck === 'check') await reached(() => held === undefined)
    const added = request('adopt')

    await reached(() => controller.state().agents.codex.adopted)
    const second = request('remove')

    hold.stop = undefined
    open()
    await Promise.all([first, added, second])

    assert.deepEqual(readOwnAgents(dir), { agents: [], removed: ['codex'] })
    assert.deepEqual(Object.keys(controller.status().agents), [])
  })
