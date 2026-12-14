import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  memoryProtectionFile,
  readMemoryProtection,
  withMemoryProtection,
  writeMemoryProtection,
} from './memory-protection-prefs.ts'
import {
  sameProcessIdentity,
  selectRuntimeChildTargets,
  stopRunningDockerContainers,
} from './memory-protection-processes.ts'
import {
  askReclaimIdle,
  collectRunningRuntimes,
  createMemoryBackoff,
  enforceMemoryProtection,
  INITIAL_BACKOFF_MS,
  MIN_IDLE_RECLAIM_SECS,
} from './memory-protection.ts'

import type { HostProcess } from './memory-protection-processes.ts'
import type { RunningRuntime } from './openab-process.ts'
import type { LocalAgentProvider } from './providers.ts'
import type { SocketLike } from './tunnel-streams.ts'

test('memory protection defaults to enabled, stopDocker defaults by machine ownership, and persists', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nuphos-mem-protect-'))

  try {
    assert.deepEqual(readMemoryProtection(dir, false), { enabled: true, stopDocker: false })
    assert.deepEqual(readMemoryProtection(dir, true), { enabled: true, stopDocker: true })
    let notified = 0
    const forwarded: unknown[] = []
    const [status, instances] = withMemoryProtection(
      () => ({ agents: {} }),
      async (req) => {
        forwarded.push(req)

        return { ok: true }
      },
      {
        read: () => readMemoryProtection(dir, false),
        write: (value) => writeMemoryProtection(dir, value, false),
      },
      () => {
        notified++
      },
    )

    assert.deepEqual(status().memoryProtection, { enabled: true, stopDocker: false })
    assert.deepEqual(
      await instances({ method: 'memoryProtection', enabled: true, stopDocker: true }),
      { enabled: true, stopDocker: true },
    )
    assert.deepEqual(status().memoryProtection, { enabled: true, stopDocker: true })
    assert.equal(notified, 1)

    await assert.rejects(instances({ method: 'memoryProtection', enabled: 'yes' }))
    await assert.rejects(
      instances({ method: 'memoryProtection', enabled: true, stopDocker: 'yes' }),
    )
    assert.deepEqual(await instances({ method: 'other' }), { ok: true })
    assert.deepEqual(forwarded, [{ method: 'other' }])

    writeFileSync(memoryProtectionFile(dir), '{broken')
    assert.deepEqual(readMemoryProtection(dir, false), { enabled: true, stopDocker: false })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('askReclaimIdle sends initialize then _openab/runtime/reclaim_idle with minIdleSecs', async () => {
  const listeners = new Map<string, ((event: { data?: unknown }) => void)[]>()
  const sent: Record<string, unknown>[] = []
  let closed = false
  const socket: SocketLike = {
    readyState: 1,
    send(data) {
      const msg = JSON.parse(String(data)) as Record<string, unknown>

      sent.push(msg)
      const fire = (payload: unknown) => {
        for (const fn of listeners.get('message') ?? []) fn({ data: JSON.stringify(payload) })
      }

      if (msg.id === 1) fire({ jsonrpc: '2.0', id: 1, result: {} })
      if (msg.id === 2) fire({ jsonrpc: '2.0', id: 2, result: { reclaimed: true } })
    },
    close() {
      closed = true
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? []

      list.push(fn as (event: { data?: unknown }) => void)
      listeners.set(type, list)
      if (type === 'open') queueMicrotask(() => fn({}))
    },
  }

  assert.equal(await askReclaimIdle(socket, MIN_IDLE_RECLAIM_SECS), true)
  assert.equal(closed, true)
  assert.deepEqual(sent, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } },
    {
      jsonrpc: '2.0',
      id: 2,
      method: '_openab/runtime/reclaim_idle',
      params: { minIdleSecs: MIN_IDLE_RECLAIM_SECS },
    },
  ])
})

test('selectRuntimeChildTargets protects all provider cores and stdio MCP servers even with zero bridges', () => {
  const scope = 'nuphos-openab-abc123.scope'
  const providers: LocalAgentProvider[] = [
    'grok',
    'opencode',
    'dsh',
    'hermes',
    'pi',
    'cursor',
    'codebuddy',
  ]
  const processes: HostProcess[] = [
    { pid: 1, ppid: 0, args: '/sbin/init' },
    { pid: 50, ppid: 1, args: 'node host.mjs' },
    // Claude with user stdio MCP server (no mcp-http-bridge) + desktop-session + bash/vite
    { pid: 100, ppid: 50, args: '/b/openab run -c claude/openab.toml', cgroup: `/${scope}` },
    { pid: 101, ppid: 100, args: 'node /b/adapters/claude-code/index.js', cgroup: `/${scope}` },
    { pid: 102, ppid: 101, args: 'claude --output-format stream-json', cgroup: `/${scope}` },
    { pid: 103, ppid: 102, args: 'npx @playwright/mcp', cgroup: `/${scope}` },
    { pid: 104, ppid: 103, args: 'node /cache/@playwright/mcp/cli.js', cgroup: `/${scope}` },
    { pid: 105, ppid: 102, args: 'node /b/desktop-session.mjs serve', cgroup: `/${scope}` },
    {
      pid: 106,
      ppid: 105,
      args: 'python3 instabox-computer-use-proxy -- open-computer-use mcp',
      cgroup: `/${scope}`,
    },
    { pid: 107, ppid: 102, args: 'bash -c npm run dev', cgroup: `/${scope}`, rssBytes: 10_000 },
    {
      pid: 108,
      ppid: 107,
      args: 'node /repo/node_modules/.bin/vite',
      cgroup: `/${scope}`,
      rssBytes: 900_000,
    },
    // Codex with NO mcp-http-bridge running: depth-3 binary + codex-code-mode must survive
    { pid: 200, ppid: 50, args: '/b/openab run -c codex/openab.toml' },
    { pid: 201, ppid: 200, args: 'node /b/adapters/codex/index.js' },
    { pid: 202, ppid: 201, args: 'node /npm/bin/codex app-server' },
    { pid: 203, ppid: 202, args: '/npm/vendor/codex app-server' },
    { pid: 204, ppid: 203, args: '/npm/vendor/codex-code-mode' },
    { pid: 205, ppid: 203, args: 'cargo test --workspace', rssBytes: 500_000 },
    // Antigravity with NO mcp-http-bridge running: depth-3 worker must survive
    { pid: 300, ppid: 50, args: '/b/openab run -c antigravity/openab.toml' },
    { pid: 301, ppid: 300, args: 'node /b/adapters/antigravity/index.mjs' },
    { pid: 302, ppid: 301, args: '/usr/local/bin/agy acp --process-per-session' },
    { pid: 303, ppid: 302, args: '/usr/local/bin/agy acp --worker' },
    { pid: 304, ppid: 303, args: 'bash -c pytest', rssBytes: 200_000 },
    // Orphaned daemon reparented to systemd inside scope
    {
      pid: 400,
      ppid: 1,
      args: 'node orphaned-dev-server.js',
      cgroup: `/user.slice/${scope}`,
      rssBytes: 700_000,
    },
    // Unrelated user process
    { pid: 500, ppid: 1, args: 'vim notes.txt', cgroup: '/user.slice/session.scope' },
  ]
  const roots: { pid: number; scope?: string; provider: LocalAgentProvider }[] = [
    { pid: 100, scope, provider: 'claude-code' },
    { pid: 200, provider: 'codex' },
    { pid: 300, provider: 'antigravity' },
  ]
  const shimToolPids: number[] = []

  providers.forEach((provider, i) => {
    const base = 1000 + i * 10

    roots.push({ pid: base, provider })
    processes.push(
      { pid: base, ppid: 50, args: `/b/openab run -c ${provider}/openab.toml` },
      { pid: base + 1, ppid: base, args: `node /b/adapters/${provider}/index.mjs` },
      { pid: base + 2, ppid: base + 1, args: `/usr/local/bin/${provider} acp` },
      { pid: base + 3, ppid: base + 2, args: 'node dev-server.js', rssBytes: 1_000 },
    )
    shimToolPids.push(base + 3)
  })

  const targets = selectRuntimeChildTargets(processes, roots, 50)

  // Largest RSS first: vite (900k), orphan (700k), cargo (500k), pytest (200k), bash (10k), shims (1k)
  assert.deepEqual(
    targets.slice(0, 5).map((p) => p.pid),
    [108, 400, 205, 304, 107],
  )
  assert.deepEqual(
    targets
      .slice(5)
      .map((p) => p.pid)
      .sort((a, b) => a - b),
    shimToolPids,
  )
})

test('sameProcessIdentity blocks SIGKILL when PID is reused between snapshot and SIGKILL', async () => {
  const original: HostProcess = {
    pid: 103,
    ppid: 102,
    args: 'vite',
    rssBytes: 800_000,
    startTime: '11111',
  }
  const reused: HostProcess = {
    pid: 103,
    ppid: 1,
    args: 'postgres',
    rssBytes: 50_000,
    startTime: '99999',
  }

  assert.equal(sameProcessIdentity(original, original), true)
  assert.equal(sameProcessIdentity(original, reused), false)
  assert.equal(
    sameProcessIdentity(
      { pid: 103, ppid: 102, args: 'vite' },
      { pid: 103, ppid: 1, args: 'postgres' },
    ),
    false,
  )

  let reads = 0
  const signals: [number, 'SIGTERM' | 'SIGKILL'][] = []
  const result = await enforceMemoryProtection({
    preferences: () => ({ enabled: true, stopDocker: false }),
    readMemoryPercent: async () => 92,
    runtimes: () => [
      { port: 4001, authKey: 'a', controlKey: 'c1', pid: 100, provider: 'claude-code' },
    ],
    selfPid: 50,
    reclaimIdle: async () => false,
    listProcesses: async () => [
      { pid: 50, ppid: 1, args: 'node host.mjs', startTime: '1' },
      { pid: 100, ppid: 50, args: 'openab', startTime: '2' },
      { pid: 101, ppid: 100, args: 'adapter', startTime: '3' },
      { pid: 102, ppid: 101, args: 'claude', startTime: '4' },
      original,
    ],
    readProcess: async (pid) => {
      if (pid !== 103) return null
      reads++

      // Identity matches before SIGTERM, but PID 103 was reused by postgres before SIGKILL.
      return reads === 1 ? original : reused
    },
    signal: (pid, sig) => {
      signals.push([pid, sig])

      return true
    },
    stopDockerContainers: async () => 0,
    waitMs: () => Promise.resolve(),
  })

  assert.deepEqual(signals, [[103, 'SIGTERM']])
  assert.equal(result.killedProcesses, 1)
})

test('largest-RSS-first stops immediately once memory drops <= 90% and respects separate stopDocker switch', async () => {
  const big: HostProcess = { pid: 103, ppid: 102, args: 'vite', rssBytes: 900_000, startTime: '10' }
  const small: HostProcess = {
    pid: 104,
    ppid: 102,
    args: 'tail',
    rssBytes: 10_000,
    startTime: '11',
  }
  const readings = [93, 78]
  const signals: [number, 'SIGTERM' | 'SIGKILL'][] = []
  let dockerCalls = 0

  const result = await enforceMemoryProtection({
    preferences: () => ({ enabled: true, stopDocker: true }),
    readMemoryPercent: async () => readings.shift() ?? 78,
    runtimes: () => [
      { port: 4001, authKey: 'a', controlKey: 'c1', pid: 100, provider: 'claude-code' },
    ],
    selfPid: 50,
    reclaimIdle: async () => false,
    listProcesses: async () => [
      { pid: 50, ppid: 1, args: 'node host.mjs', startTime: '1' },
      { pid: 100, ppid: 50, args: 'openab', startTime: '2' },
      { pid: 101, ppid: 100, args: 'adapter', startTime: '3' },
      { pid: 102, ppid: 101, args: 'claude', startTime: '4' },
      small,
      big,
    ],
    readProcess: async (pid) => {
      if (pid === 103) return big
      if (pid === 104) return small

      return null
    },
    signal: (pid, sig) => {
      signals.push([pid, sig])

      return true
    },
    stopDockerContainers: async () => ++dockerCalls,
    waitMs: () => Promise.resolve(),
  })

  assert.deepEqual(signals, [
    [103, 'SIGTERM'],
    [103, 'SIGKILL'],
  ])
  assert.equal(result.killedProcesses, 1)
  assert.equal(result.stoppedContainers, 0)
  assert.equal(dockerCalls, 0)
})

test('above 95% restarts all openab runtimes after tier 1 and tier 2, and respects backoff cooldown', async () => {
  const openabProc: HostProcess = { pid: 100, ppid: 50, args: 'openab', startTime: '2' }
  const signals: [number, 'SIGTERM' | 'SIGKILL'][] = []
  let dockerCalls = 0
  let nowMs = 1_000_000
  const backoff = createMemoryBackoff()

  const runOnce = () =>
    enforceMemoryProtection({
      preferences: () => ({ enabled: true, stopDocker: true }),
      readMemoryPercent: async () => 97,
      runtimes: () => [
        { port: 4001, authKey: 'a', controlKey: 'c1', pid: 100, provider: 'claude-code' },
      ],
      selfPid: 50,
      now: () => nowMs,
      backoff,
      reclaimIdle: async () => false,
      // Simulates win32 or no child processes: skips child kills, stops Docker, then restarts openab.
      listProcesses: async () => [],
      readProcess: async (pid) => (pid === 100 ? openabProc : null),
      signal: (pid, sig) => {
        signals.push([pid, sig])

        return true
      },
      stopDockerContainers: async () => {
        dockerCalls++

        return 2
      },
      waitMs: () => Promise.resolve(),
    })

  const first = await runOnce()

  assert.equal(first.stoppedContainers, 2)
  assert.equal(first.restartedRuntimes, 1)
  assert.deepEqual(signals, [
    [100, 'SIGTERM'],
    [100, 'SIGKILL'],
  ])

  // Five seconds later, backoff suppresses thrashing while memory stays high.
  nowMs += 5_000
  const second = await runOnce()

  assert.equal(second.stoppedContainers, 0)
  assert.equal(second.restartedRuntimes, 0)
  assert.equal(dockerCalls, 1)

  // After INITIAL_BACKOFF_MS expires, another pass runs with doubled delay.
  nowMs += INITIAL_BACKOFF_MS
  const third = await runOnce()

  assert.equal(third.stoppedContainers, 2)
  assert.equal(third.restartedRuntimes, 1)
  assert.equal(backoff.critical.delayMs, INITIAL_BACKOFF_MS * 2)
})

test('tier 2 and tier 3 cooldown hold when memory drops after action and regrows before INITIAL_BACKOFF_MS', async () => {
  const child: HostProcess = {
    pid: 103,
    ppid: 102,
    args: 'node vite',
    rssBytes: 900_000,
    startTime: '5',
  }
  const openabProc: HostProcess = {
    pid: 100,
    ppid: 50,
    args: '/b/openab run -c a.toml',
    startTime: '2',
  }
  const backoff = createMemoryBackoff()
  let nowMs = 1_000_000
  let totalKills = 0
  let totalRestarts = 0

  // 92 -> 88 on action, then regrows to 92 every 5s: must not kill again before INITIAL_BACKOFF_MS
  for (let tick = 0; tick < 6; tick++) {
    let mem = 92
    const res = await enforceMemoryProtection({
      preferences: () => ({ enabled: true, stopDocker: false }),
      readMemoryPercent: async () => mem,
      runtimes: () => [
        { port: 4001, authKey: 'a', controlKey: 'c1', pid: 100, provider: 'claude-code' },
      ],
      selfPid: 50,
      now: () => nowMs,
      backoff,
      reclaimIdle: async () => false,
      listProcesses: async () => [
        { pid: 50, ppid: 1, args: 'node host.mjs', startTime: '1' },
        openabProc,
        { pid: 101, ppid: 100, args: 'adapter', startTime: '3' },
        { pid: 102, ppid: 101, args: 'claude', startTime: '4' },
        child,
      ],
      readProcess: async (pid) => (pid === 103 ? child : null),
      signal: () => {
        mem = 88

        return true
      },
      waitMs: () => Promise.resolve(),
    })

    totalKills += res.killedProcesses
    nowMs += 5_000
  }
  assert.equal(totalKills, 1)

  // 97 -> 85 on restart, then regrows to 97 every 5s: must not restart again before INITIAL_BACKOFF_MS
  const criticalBackoff = createMemoryBackoff()

  nowMs = 2_000_000
  for (let tick = 0; tick < 6; tick++) {
    let mem = 97
    const res = await enforceMemoryProtection({
      preferences: () => ({ enabled: true, stopDocker: false }),
      readMemoryPercent: async () => mem,
      runtimes: () => [
        { port: 4001, authKey: 'a', controlKey: 'c1', pid: 100, provider: 'claude-code' },
      ],
      selfPid: 50,
      now: () => nowMs,
      backoff: criticalBackoff,
      reclaimIdle: async () => false,
      listProcesses: async () => [],
      readProcess: async (pid) => (pid === 100 ? openabProc : null),
      signal: () => {
        mem = 85

        return true
      },
      waitMs: () => Promise.resolve(),
    })

    totalRestarts += res.restartedRuntimes
    nowMs += 5_000
  }
  assert.equal(totalRestarts, 1)

  // Dropping to <= 80% resets backoff so a later spike is handled immediately.
  await enforceMemoryProtection({
    preferences: () => ({ enabled: true, stopDocker: false }),
    readMemoryPercent: async () => 80,
    runtimes: () => [],
    now: () => nowMs,
    backoff: criticalBackoff,
  })
  assert.equal(criticalBackoff.critical.delayMs, 0)
  assert.equal(criticalBackoff.critical.until, 0)
})

test('tier 3 verifies ppid === selfPid and openab args before sending SIGTERM', async () => {
  const signals: [number, 'SIGTERM' | 'SIGKILL'][] = []
  const procs = new Map<number, HostProcess>([
    [100, { pid: 100, ppid: 1, args: 'postgres: writer', startTime: '99' }],
    [101, { pid: 101, ppid: 999, args: '/b/openab run -c other.toml', startTime: '98' }],
    [102, { pid: 102, ppid: 50, args: '/b/openab run -c ours.toml', startTime: '97' }],
  ])

  const res = await enforceMemoryProtection({
    preferences: () => ({ enabled: true, stopDocker: false }),
    readMemoryPercent: async () => 97,
    runtimes: () => [
      { port: 4001, authKey: 'a', controlKey: 'c1', pid: 100 },
      { port: 4002, authKey: 'a', controlKey: 'c2', pid: 101 },
      { port: 4003, authKey: 'a', controlKey: 'c3', pid: 102 },
    ],
    selfPid: 50,
    reclaimIdle: async () => false,
    listProcesses: async () => [],
    readProcess: async (pid) => procs.get(pid) ?? null,
    signal: (pid, sig) => {
      signals.push([pid, sig])

      return true
    },
    waitMs: () => Promise.resolve(),
  })

  assert.equal(res.restartedRuntimes, 1)
  assert.deepEqual(signals, [
    [102, 'SIGTERM'],
    [102, 'SIGKILL'],
  ])
})

test('stopRunningDockerContainers lists running container IDs and stops them with 5s grace', async () => {
  const calls: [string, readonly string[]][] = []
  const count = await stopRunningDockerContainers((async (
    file: string,
    args: readonly string[],
  ) => {
    calls.push([file, args])
    if (args[0] === 'ps') return { stdout: 'abc123\ndef456\n', stderr: '' }

    return { stdout: '', stderr: '' }
  }) as unknown as Parameters<typeof stopRunningDockerContainers>[0])

  assert.equal(count, 2)
  assert.deepEqual(calls, [
    ['docker', ['ps', '-q']],
    ['docker', ['stop', '--time', '5', 'abc123', 'def456']],
  ])
})

test('does nothing at 80%, when disabled, or with stopDocker off at 93%', async () => {
  let dockerStops = 0
  const disabled = await enforceMemoryProtection({
    preferences: () => ({ enabled: false, stopDocker: true }),
    readMemoryPercent: async () => 98,
    runtimes: () => [{ port: 4001, authKey: 'a', controlKey: 'c1', pid: 100 }],
    reclaimIdle: async () => true,
    listProcesses: async () => [],
    stopDockerContainers: async () => ++dockerStops,
    waitMs: () => Promise.resolve(),
  })

  assert.equal(disabled.reclaimedIdle, 0)
  assert.equal(disabled.stoppedContainers, 0)

  const noDocker = await enforceMemoryProtection({
    preferences: () => ({ enabled: true, stopDocker: false }),
    readMemoryPercent: async () => 93,
    runtimes: () => [{ port: 4001, authKey: 'a', controlKey: 'c1', pid: 100 }],
    reclaimIdle: async () => false,
    listProcesses: async () => [],
    stopDockerContainers: async () => ++dockerStops,
    waitMs: () => Promise.resolve(),
  })

  assert.equal(noDocker.stoppedContainers, 0)
  assert.equal(dockerStops, 0)
})

test('collectRunningRuntimes includes both built-in providers and added instances', () => {
  const builtIn: RunningRuntime = { port: 4001, authKey: 'a', controlKey: 'c1', pid: 10 }
  const added: RunningRuntime = { port: 4002, authKey: 'b', controlKey: 'c2', pid: 20 }
  const found = collectRunningRuntimes(
    {
      agents: { 'claude-code': {}, codex: {} },
      instances: [{ instanceId: 'inst-1', provider: 'codex' }],
    },
    (provider, instanceId) => {
      if (provider === 'claude-code' && !instanceId) return builtIn
      if (provider === 'codex' && instanceId === 'inst-1') return added

      return null
    },
  )

  assert.deepEqual(found, [builtIn, added])
})
