import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { LocalRuntimeController } from './controller.ts'
import { watchRefreshTargets } from './cli-host-session.ts'
import { withHostProvider } from './host-provider.ts'
import { writeOwnAgents } from './own-agents.ts'

import type { AgentCliStatus, LocalAgentProvider } from './agent-cli.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'
import type { LocalRuntimeTunnelStatus } from './tunnel-protocol.ts'

const DATA = mkdtempSync(path.join(os.tmpdir(), 'nuphos-controller-'))

process.on('exit', () => rmSync(DATA, { recursive: true, force: true }))

const adapter = (provider: string) => ({
  entry: `/b/${provider}.js`,
  bridge: '/b/bridge.mjs',
  version: `${provider}@1`,
})

function harness(
  cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = {},
  agentHome = true,
  cliCache: Record<string, Partial<Record<LocalAgentProvider, AgentCliStatus>>> = {},
  bundled = { current: true },
  more: Partial<LocalRuntimeControllerDeps> = {},
) {
  // Both users list the two agents the mock bundle carries.
  for (const user of ['alice', 'bob'])
    writeOwnAgents(path.join(DATA, 'users', user), ['claude-code', 'codex'])
  const events: string[] = []
  const probeHomes: (string | undefined)[] = []
  let changes = 0
  const seenCli: (AgentCliStatus | null)[] = []
  const exits: ((code: number | null) => void)[] = []
  let tunnelChange:
    ((connected: boolean, superseded: boolean, revoked?: boolean) => void) | undefined
  let tunnelStatus: (() => LocalRuntimeTunnelStatus) | undefined
  let tunnelRuntime: ((provider: LocalAgentProvider) => unknown) | undefined
  const envReads: boolean[] = []
  let usage: unknown
  let usageReads = 0
  const usageEnvs: { provider: LocalAgentProvider; env: NodeJS.ProcessEnv }[] = []
  const deps: LocalRuntimeControllerDeps = {
    bundle: () =>
      bundled.current
        ? {
            root: '/b',
            openab: '/b/openab',
            adapters: { 'claude-code': adapter('claude'), codex: adapter('codex') },
          }
        : null,
    dataDir: () => DATA,
    nodeExecPath: '/electron',
    backendUrl: 'https://api.example.com',
    userEnv: (fresh = false) => {
      envReads.push(fresh)

      return Promise.resolve({ PATH: '/bin' })
    },
    probeCli: (provider, _env, agentHome) => {
      probeHomes.push(agentHome)

      return Promise.resolve(
        cli[provider] ?? { installed: true, path: `/bin/${provider}`, loggedIn: true },
      )
    },
    readUsage: (provider, env) => {
      usageEnvs.push({ provider, env })
      usageReads += 1

      return Promise.resolve(usage)
    },
    readCliCache: (userId) => cliCache[userId] ?? {},
    writeCliCache: (userId, value) => {
      cliCache[userId] = value
    },
    onChange: () => {
      changes += 1
      seenCli.push(controller.state().agents['claude-code'].cli)
    },
    prepareAgentHome: (provider, userDir) =>
      agentHome ? path.join(userDir, `${provider}-home`) : undefined,
    registerDevice: () => {
      events.push('register')

      return Promise.resolve()
    },
    probeModels: () => Promise.reject(new Error('not in tests')),
    createProcess: () => ({
      start: (options) => {
        events.push(`start:${options.provider}:${options.workspace}:${options.agentHome}`)

        return Promise.resolve({ port: 1, authKey: 'k', controlKey: 'c' })
      },
      stop: () => {
        events.push('stop')

        return Promise.resolve()
      },
      onExit: (listener) => {
        exits.push(listener)

        return () => {}
      },
    }),
    createTunnel: (runtime, status, onChange) => {
      tunnelRuntime = runtime
      tunnelChange = onChange
      tunnelStatus = status

      return {
        start: () => events.push('tunnel:start'),
        stop: () => {
          events.push('tunnel:stop')
          onChange(false, false)
        },
        sendStatus: () => {},
        reconnectNow: () => events.push('tunnel:reconnect'),
      }
    },
    ...more,
  }

  // The two agents the mock bundle carries.
  const controller = new LocalRuntimeController(deps, ['claude-code', 'codex'])

  return {
    controller,
    events,
    exits,
    connect: (connected: boolean, superseded = false, revoked = false) => {
      tunnelChange?.(connected, superseded, revoked)
    },
    status: () => tunnelStatus?.(),
    /** What a stream from Nuphos gets when it asks for this agent. */
    stream: (provider: LocalAgentProvider) => tunnelRuntime?.(provider) ?? null,
    envReads,
    reportUsage: (value: unknown) => {
      usage = value
    },
    usageReads: () => usageReads,
    usageEnvs,
    changes: () => changes,
    seenCli,
    cliCache,
    probeHomes,
  }
}

const workspace = path.join(DATA, 'users', 'alice', 'workspace')
const home = (provider: LocalAgentProvider) => path.join(DATA, 'users', 'alice', `${provider}-home`)

const started = (provider: LocalAgentProvider) => `start:${provider}:${workspace}:${home(provider)}`

test('signing in connects the tunnel and starts every installed agent, with no switch', async () => {
  const { controller, events, status } = harness()

  await controller.setUser('alice')

  assert.deepEqual(
    [...events].sort(),
    ['register', started('claude-code'), started('codex'), 'tunnel:start'].sort(),
  )
  assert.ok(events.indexOf('register') < events.indexOf('tunnel:start'))
  assert.deepEqual(Object.keys(status()?.agents ?? {}), ['claude-code', 'codex'])
})

test('the last known sign-in shows at once after a restart, then the fresh probe replaces it', async () => {
  const signedOut: AgentCliStatus = { installed: true, path: '/bin/claude-code', loggedIn: false }
  const cached: AgentCliStatus = { installed: true, path: '/bin/claude-code', loggedIn: true }
  const { controller, seenCli, cliCache } = harness({ 'claude-code': signedOut }, true, {
    alice: { 'claude-code': cached },
  })

  await controller.setUser('alice')

  assert.deepEqual(
    seenCli.find((cli) => cli !== null),
    cached,
  )
  assert.deepEqual(controller.state().agents['claude-code'].cli, signedOut)
  assert.deepEqual(cliCache.alice?.['claude-code'], signedOut)
})

test('a signed-out CLI still runs, so its team can sign it in through it', async () => {
  const { controller, status, stream } = harness({
    codex: { installed: true, path: process.execPath, loggedIn: false },
  })

  await controller.setUser('alice')
  assert.ok(stream('codex'))
  assert.equal(status()?.agents.codex?.cli.loggedIn, false)
})

test('the tunnel stays up with no agent installed, so the owner’s other computers can see it', async () => {
  const { controller, events, status } = harness({
    'claude-code': { installed: false },
    codex: { installed: false },
  })

  await controller.setUser('alice')

  assert.deepEqual(events, ['register', 'tunnel:start'])
  assert.deepEqual(status()?.agents, {})
})

test('online is exactly whether the tunnel is connected and that agent runs', async () => {
  const { controller, connect } = harness({ codex: { installed: false } })

  await controller.setUser('alice')
  assert.equal(controller.state().agents['claude-code'].online, false)
  connect(true)
  assert.equal(controller.state().agents['claude-code'].online, true)
  assert.equal(controller.state().agents.codex.online, false)
  connect(false)
  assert.equal(controller.state().agents['claude-code'].online, false)
})

test("this computer's connection says why it is not online, or that it is on its way back", async () => {
  const { controller, connect } = harness()

  assert.equal(controller.state().connection, undefined)
  await controller.setUser('alice')
  assert.equal(controller.state().connection, 'reconnecting')
  connect(true)
  assert.equal(controller.state().connection, 'online')
  connect(false)
  assert.equal(controller.state().connection, 'reconnecting')
  connect(false, true)
  assert.equal(controller.state().connection, 'superseded')
  connect(false, false, true)
  assert.equal(controller.state().connection, 'revoked')
})

test('installing a CLI later starts that agent on the next check', async () => {
  const cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = { codex: { installed: false } }
  const { controller, events } = harness(cli)

  await controller.setUser('alice')
  events.length = 0
  delete cli.codex
  await controller.refresh()

  assert.deepEqual(events, [started('codex')])
})

test('a stream asking for an agent whose CLI was missing looks for it again', async () => {
  const cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = { codex: { installed: false } }
  const { controller, events, stream, envReads } = harness(cli)

  await controller.setUser('alice')
  events.length = 0
  envReads.length = 0

  // Still missing: asked twice at once, it looks once, with the shell's current PATH.
  assert.equal(stream('codex'), null)
  assert.equal(stream('codex'), null)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(envReads, [true])
  assert.deepEqual(events, [])

  // Reading the state is not asking for the agent.
  controller.state()
  controller.runtime('codex')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(envReads, [true])

  // Installed since: the next ask starts it, and the one after is served by it.
  cli.codex = { installed: true, path: process.execPath, loggedIn: true }
  assert.equal(stream('codex'), null)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, [started('codex')])
  assert.ok(stream('codex'))
  assert.equal(envReads.filter(Boolean).length, 2)
})

/** A CLI file the way the Claude app keeps its copy: under a folder named for its version. */
function claudeAppCli(root: string, version: string): string {
  const file = path.join(root, version, 'claude')

  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, '')
  chmodSync(file, 0o755)

  return file
}

test('an agent whose CLI file is gone looks for it again and runs the copy that replaced it', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-code-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = {
    'claude-code': { installed: true, path: claudeAppCli(root, '2.1.325'), loggedIn: true },
  }
  const { controller, events, stream } = harness(cli)

  await controller.setUser('alice')
  events.length = 0
  assert.ok(stream('claude-code'))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, [])

  // The Claude app updates: the version the agent runs is deleted, a newer one takes its place.
  rmSync(path.join(root, '2.1.325'), { recursive: true })
  const replacement = claudeAppCli(root, '2.1.328')

  cli['claude-code'] = { installed: true, path: replacement, loggedIn: true }
  assert.equal(stream('claude-code'), null)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ['stop', started('claude-code')])
  assert.ok(stream('claude-code'))
  const now = controller.state().agents['claude-code'].cli

  assert.equal(now?.installed && now.path, replacement)
})

test('an agent whose CLI file is gone with nothing to replace it says it is not installed', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-code-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = {
    'claude-code': { installed: true, path: claudeAppCli(root, '2.1.325'), loggedIn: true },
  }
  const { controller, events, stream } = harness(cli)

  await controller.setUser('alice')
  events.length = 0
  rmSync(path.join(root, '2.1.325'), { recursive: true })
  cli['claude-code'] = { installed: false }
  assert.equal(stream('claude-code'), null)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ['stop'])
  assert.deepEqual(controller.state().agents['claude-code'].cli, { installed: false })
})

test('Check restarts an agent whose CLI moved, so a reinstall takes effect at once', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-code-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = {
    'claude-code': { installed: true, path: claudeAppCli(root, '2.1.325'), loggedIn: true },
  }
  const { controller, events } = harness(cli)

  await controller.setUser('alice')
  events.length = 0

  // Nothing moved: the running agents are left alone.
  await controller.refresh()
  assert.deepEqual(events, [])

  rmSync(path.join(root, '2.1.325'), { recursive: true })
  cli['claude-code'] = { installed: true, path: claudeAppCli(root, 'local'), loggedIn: true }
  await controller.refresh()
  assert.deepEqual(events, ['stop', started('claude-code')])
})

test('a bundle staged while the app runs starts the agents without a restart', async () => {
  const bundled = { current: false }
  const { controller, events } = harness({}, true, {}, bundled)

  await controller.setUser('alice')
  assert.equal(controller.state().agents.codex.available, false)
  assert.ok(!events.some((event) => event.startsWith('start:')))
  bundled.current = true
  await controller.refresh(true)

  assert.equal(controller.state().agents.codex.available, true)
  assert.deepEqual(
    events.filter((event) => event.startsWith('start:')).sort(),
    [started('claude-code'), started('codex')].sort(),
  )
})

test('an account switch stops the previous user’s agents and never inherits them', async () => {
  const { controller, events, connect } = harness()

  await controller.setUser('alice')
  connect(true)
  events.length = 0

  await controller.setUser('bob')

  assert.equal(events.filter((event) => event === 'stop').length, 2)
  assert.ok(events.includes('tunnel:stop'))
  assert.ok(controller.state().workspace?.includes(`${path.sep}bob${path.sep}`))
})

test('signing out stops everything', async () => {
  const { controller, events } = harness()

  await controller.setUser('alice')
  events.length = 0
  await controller.setUser(null)

  assert.ok(events.includes('stop'))
  assert.ok(events.includes('tunnel:stop'))
  assert.equal(controller.state().workspace, null)
})

test('a missing CLI is reported for that agent instead of starting it', async () => {
  const { controller, events } = harness({ codex: { installed: false } })

  await controller.setUser('alice')

  assert.match(controller.state().agents.codex.error ?? '', /Install Codex/u)
  assert.ok(!events.includes(started('codex')))
})

test('when openab dies the agent drops out and comes back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { controller, events, exits, connect } = harness({ codex: { installed: false } })

  await controller.setUser('alice')
  connect(true)
  events.length = 0
  exits[0]?.(1)

  assert.equal(controller.state().agents['claude-code'].online, false)
  t.mock.timers.tick(1_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, [started('claude-code')])
})

test('why an agent is absent is reported, and cleared once it starts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let fail = true
  const { controller, connect, status } = harness(
    { codex: { installed: false } },
    true,
    {},
    undefined,
    {
      createProcess: () => ({
        start: () =>
          fail
            ? Promise.reject(new Error('spawn failed'))
            : Promise.resolve({ port: 1, authKey: 'k', controlKey: 'c' }),
        stop: () => Promise.resolve(),
        onExit: () => () => {},
      }),
    },
  )

  await controller.setUser('alice')
  connect(true)
  assert.match(status()?.agentErrors?.['claude-code'] ?? '', /failed to start/u)

  fail = false
  t.mock.timers.tick(1_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(status()?.agentErrors?.['claude-code'], undefined)
})

test('waking the computer redials immediately', async () => {
  const { controller, events } = harness()

  await controller.setUser('alice')
  controller.reconnect()

  assert.equal(events.at(-1), 'tunnel:reconnect')
})

test('another app taking over is the one error that does not heal on its own', async () => {
  const { controller, connect } = harness()

  await controller.setUser('alice')
  connect(true)
  connect(false, true)

  assert.match(controller.state().agents['claude-code'].error ?? '', /took over/u)
})

test('an agent does not start at all when its isolated home cannot be prepared', async () => {
  const { controller, events } = harness({}, false)

  await controller.setUser('alice')

  assert.deepEqual(events, ['register', 'tunnel:start'])
  assert.match(controller.state().agents.codex.error ?? '', /codex login/u)
  assert.match(controller.state().agents['claude-code'].error ?? '', /separate Claude Code home/u)
})

test('an agent starts without waiting for usage, then reports what it reads', async () => {
  const { controller, status, reportUsage } = harness()

  reportUsage({ seven_day: { utilization: 7, resets_at: null } })
  await controller.setUser('alice')

  // The sampler runs after startProcess, so give its microtasks a turn.
  await new Promise((resolve) => setTimeout(resolve, 0))
  const claude = status()?.agents['claude-code']

  assert.deepEqual(claude?.usage, { seven_day: { utilization: 7, resets_at: null } })
  assert.equal(typeof claude?.usageAt, 'string')
  await controller.shutdown()
})

test('a provider that will not answer leaves the last reading in place', async () => {
  const { controller, status, reportUsage } = harness()

  reportUsage({ seven_day: { utilization: 7, resets_at: null } })
  await controller.setUser('alice')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const first = status()?.agents['claude-code']?.usageAt

  reportUsage(undefined)
  await controller.refresh()
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(status()?.agents['claude-code']?.usage, {
    seven_day: { utilization: 7, resets_at: null },
  })
  assert.equal(status()?.agents['claude-code']?.usageAt, first)
  await controller.shutdown()
})

test('a restart loop cannot ask the provider on every backoff tick', async () => {
  const { controller, usageReads } = harness()

  await controller.setUser('alice')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const afterLaunch = usageReads()

  // A crash loop goes straight back through startProcess, which samples again.
  await controller.refresh(true)
  await new Promise((resolve) => setTimeout(resolve, 0))

  // Two agents, one read each: the floor holds for everything but a sign-in,
  // and `refresh` re-probed the CLI without the login changing.
  assert.equal(afterLaunch, 2)
  assert.equal(usageReads(), 2)
  await controller.shutdown()
})

test('the signed-out watch does not re-read a signed-in agent’s usage', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  const cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = {
    codex: { installed: true, path: '/bin/codex', loggedIn: false },
  }
  const { controller, usageReads } = harness(cli)

  await controller.setUser('alice')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const afterLaunch = usageReads()

  // Past the sign-in floor, inside the regular one: a forced read would land here.
  t.mock.timers.tick(31_000)
  await controller.refresh(false, ['codex'])
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(usageReads(), afterLaunch)

  // Signing Codex in is the event that does earn a read.
  cli.codex = { installed: true, path: '/bin/codex', loggedIn: true }
  t.mock.timers.tick(31_000)
  await controller.refresh(false, ['codex'])
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(usageReads(), afterLaunch + 1)
  await controller.shutdown()
})

test('a sign-in’s check does not wait for the usage read it starts', async () => {
  const cli: Partial<Record<LocalAgentProvider, AgentCliStatus>> = {
    codex: { installed: true, path: '/bin/codex', loggedIn: false },
  }
  // Usage reads left unanswered, as a slow CLI's are for longer than a sign-in's commit waits.
  const reads: ((usage: unknown) => void)[] = []
  const { controller } = harness(
    cli,
    true,
    {},
    { current: true },
    {
      readUsage: () =>
        new Promise((resolve) => {
          reads.push(resolve)
        }),
    },
  )

  await controller.setUser('alice')
  cli.codex = { installed: true, path: '/bin/codex', loggedIn: true }
  const checked = await Promise.race([
    controller.refresh(false, ['codex'], true).then(() => 'checked'),
    new Promise((resolve) => setTimeout(resolve, 1_000, 'waited for usage')),
  ])

  assert.equal(checked, 'checked')
  assert.ok(reads.length > 0)
  for (const answer of reads) answer(undefined)
  await controller.shutdown()
})

test('saving or removing a key restarts the running agent with what it uses now', async () => {
  const claudeHome = home('claude-code')
  const settings = path.join(claudeHome, 'settings.json')
  const starts: string[] = []
  let missing = false
  let stops = 0
  const host = withHostProvider(
    { ANTHROPIC_API_KEY: 'host-key' },
    {
      // As the CLI answers: signed in once a key is in its settings.
      probeCli: (provider) =>
        Promise.resolve({
          installed: !missing,
          path: `/bin/${provider}`,
          loggedIn: provider === 'claude-code' && existsSync(settings),
        }),
      prepareAgentHome: (provider, userDir) => path.join(userDir, `${provider}-home`),
      createProcess: () => ({
        start: (options) => {
          starts.push(`${options.provider}:${options.secretEnv?.ANTHROPIC_API_KEY ?? 'own'}`)

          return Promise.resolve({ port: 1, authKey: 'k', controlKey: 'c' })
        },
        stop: () => {
          stops += 1

          return Promise.resolve()
        },
        onExit: () => () => undefined,
      }),
    } as Partial<LocalRuntimeControllerDeps> as LocalRuntimeControllerDeps,
    () => {},
  )
  const { controller } = harness({}, true, {}, { current: true }, host)

  mkdirSync(claudeHome, { recursive: true })
  await controller.setUser('alice')
  assert.deepEqual([...starts].sort(), ['claude-code:host-key', 'codex:own'])

  // A sign-in commits after a key is saved. Removing it sends nothing, so the periodic check
  // of `nuphos agent` is what finds it.
  writeFileSync(settings, '{"env":{"ANTHROPIC_API_KEY":"own-key"}}')
  await controller.refresh(false, ['claude-code'], true)
  assert.deepEqual(starts.slice(2), ['claude-code:own'])
  await controller.refresh(false)
  assert.equal(starts.length, 3)

  // One check without the CLI, as while an install replaces it, then one with it.
  const stopped = stops

  missing = true
  await controller.refresh(false, ['claude-code'])
  missing = false
  await controller.refresh(false, ['claude-code'])
  assert.deepEqual([starts.length, stops], [3, stopped])

  rmSync(settings)
  const { providers } = watchRefreshTargets(controller.state(), {
    ANTHROPIC_API_KEY: 'host-key',
  })

  await controller.refresh(false, providers)
  assert.deepEqual(starts.slice(3), ['claude-code:host-key'])

  // A key saved while the CLI is missing: the commit still stops what runs with the host variables.
  const running = stops

  writeFileSync(settings, '{"env":{"ANTHROPIC_API_KEY":"own-key"}}')
  missing = true
  await controller.refresh(false, ['claude-code'], true)
  assert.ok(stops > running)
  assert.equal(starts.length, 4)
  await controller.shutdown()
})

test('a login observed by Check is recorded even though launching stops the agent first', async () => {
  // No process until the CLI is signed in: the Codex case from review.
  const installed: Partial<Record<LocalAgentProvider, AgentCliStatus>> = {
    codex: { installed: false },
  }
  const { controller, status, reportUsage, usageReads } = harness(installed)

  await controller.setUser('alice')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(status()?.agents.codex, undefined)

  reportUsage({ plan_type: 'plus' })
  // The terminal login lands, so Check now sees a signed-in CLI and launches it.
  installed.codex = { installed: true, path: '/bin/codex', loggedIn: true }
  await controller.refresh()
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(status()?.agents.codex?.usage, { plan_type: 'plus' })
  assert.equal(typeof status()?.agents.codex?.usageAt, 'string')
  assert.ok(usageReads() >= 1)
  await controller.shutdown()
})

test('startup and refresh probe the same isolated homes used by the adapters', async () => {
  const { controller, probeHomes } = harness()

  await controller.setUser('alice')
  assert.deepEqual(probeHomes, [home('claude-code'), home('codex')])
  probeHomes.length = 0
  await controller.refresh()
  assert.deepEqual(probeHomes, [home('claude-code'), home('codex')])
  await controller.setUser(null)
  probeHomes.length = 0
  await controller.refresh()
  assert.deepEqual(probeHomes, [])
})

test('reconnecting Claude after login leaves the Codex process running', async () => {
  const { controller, events } = harness()

  await controller.setUser('alice')
  events.length = 0
  await controller.refresh(true, ['claude-code'])
  assert.deepEqual(events, ['stop', started('claude-code')])
})

test('usage reads the same provider credentials as the running agents', async () => {
  const { controller, usageEnvs } = harness()

  await controller.setUser('alice')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(
    usageEnvs.find((entry) => entry.provider === 'claude-code')?.env.CLAUDE_CONFIG_DIR,
    home('claude-code'),
  )
  assert.equal(
    usageEnvs.find((entry) => entry.provider === 'claude-code')?.env
      .CLAUDE_SECURESTORAGE_CONFIG_DIR,
    process.platform === 'darwin' ? '' : home('claude-code'),
  )
  assert.equal(usageEnvs.find((entry) => entry.provider === 'codex')?.env.CODEX_HOME, home('codex'))
  await controller.setUser(null)
})

test('reconnecting Codex after login leaves the Claude process running', async () => {
  const { controller, events } = harness()

  await controller.setUser('alice')
  events.length = 0
  await controller.refresh(true, ['codex'])
  assert.deepEqual(events, ['stop', started('codex')])
  await controller.shutdown()
})

test('a host run by the `nuphos` CLI reports that CLI, which a Box updates by', async () => {
  const { tunnelStatusOf } = await import('./controller-status.ts')
  const agents = {
    'claude-code': { runtime: null },
    codex: { runtime: null },
    grok: { runtime: null },
    antigravity: { runtime: null },
    opencode: { runtime: null },
    dsh: { runtime: null },
    hermes: { runtime: null },
    pi: { runtime: null },
    cursor: { runtime: null },
    codebuddy: { runtime: null },
    minimax: { runtime: null },
    copilot: { runtime: null },
    omp: { runtime: null },
    custom: { runtime: null },
  } as unknown as Parameters<typeof tunnelStatusOf>[0]
  const before = process.env.NUPHOS_CLI_VERSION

  process.env.NUPHOS_CLI_VERSION = '0.4.0'
  try {
    assert.equal(tunnelStatusOf(agents, 'https://api.test').cliVersion, '0.4.0')
    delete process.env.NUPHOS_CLI_VERSION
    // The Desktop app runs the same host and is not a CLI: it reports none.
    assert.equal('cliVersion' in tunnelStatusOf(agents, 'https://api.test'), false)
  } finally {
    if (before === undefined) delete process.env.NUPHOS_CLI_VERSION
    else process.env.NUPHOS_CLI_VERSION = before
  }
})

test('a running agent reports which account it spends beside its usage, not in its CLI status', async () => {
  const { tunnelStatusOf } = await import('./controller-status.ts')
  const signedIn = {
    installed: true,
    path: '/bin/claude',
    loggedIn: true,
    accountKey: '359cc9796000792b',
  }
  const agents = Object.fromEntries(
    [
      'claude-code',
      'codex',
      'grok',
      'antigravity',
      'opencode',
      'dsh',
      'hermes',
      'pi',
      'cursor',
      'codebuddy',
      'minimax',
      'copilot',
      'omp',
      'custom',
    ].map((p) => [p, p === 'claude-code' ? { runtime: {}, cli: signedIn } : { runtime: null }]),
  ) as unknown as Parameters<typeof tunnelStatusOf>[0]

  assert.deepEqual(tunnelStatusOf(agents, 'https://api.test').agents['claude-code'], {
    cli: { installed: true, loggedIn: true },
    accountKey: '359cc9796000792b',
  })
})

test('a provider that failed its version probe re-probes once while outdated and starts once upgraded', async () => {
  let codexCli: AgentCliStatus = {
    installed: false,
    error:
      'Codex 0.120.0 is too old to run here. Update Codex to 0.155.0 or newer, then try again.',
  }
  const probed: LocalAgentProvider[] = []
  const { controller, events } = harness(
    {},
    true,
    {},
    { current: true },
    {
      probeCli: (provider) => {
        probed.push(provider)

        return Promise.resolve(
          provider === 'codex'
            ? codexCli
            : { installed: true, path: `/bin/${provider}`, loggedIn: true },
        )
      },
    },
  )

  await controller.setUser('alice')
  assert.equal(controller.state().agents['codex'].online, false)
  assert.match(controller.state().agents['codex'].error ?? '', /0\.120\.0/)

  // Still outdated on a periodic check: probes once (not twice via launch) and updates the error.
  events.length = 0
  probed.length = 0
  codexCli = {
    installed: false,
    error:
      'Codex 0.130.0 is too old to run here. Update Codex to 0.155.0 or newer, then try again.',
  }
  await controller.refresh(false, ['codex'])
  assert.deepEqual(probed, ['codex'])
  assert.equal(events.length, 0)
  assert.match(controller.state().agents['codex'].error ?? '', /0\.130\.0/)

  // Upgraded on the host: the next refresh starts the agent and clears the stale error.
  probed.length = 0
  codexCli = { installed: true, path: '/bin/codex', version: '0.155.0', loggedIn: true }
  await controller.refresh(false, ['codex'])
  assert.deepEqual(events, [started('codex')])
  assert.equal(controller.state().agents['codex'].error, undefined)
  await controller.shutdown()
})
