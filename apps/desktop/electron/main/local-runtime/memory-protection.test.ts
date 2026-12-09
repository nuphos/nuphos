import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  askReclaimIdle,
  collectRunningRuntimes,
  enforceMemoryProtection,
  memoryProtectionFile,
  readMemoryProtection,
  selectRuntimeChildTargets,
  withMemoryProtection,
  writeMemoryProtection,
} from './memory-protection.ts'

import type { HostProcess } from './memory-protection.ts'
import type { RunningRuntime } from './openab-process.ts'
import type { SocketLike } from './tunnel-streams.ts'

test('memory protection defaults to enabled and persists updates through the tunnel wrapper', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nuphos-mem-protect-'))

  try {
    assert.deepEqual(readMemoryProtection(dir), { enabled: true })
    let notified = 0
    const forwarded: unknown[] = []
    const [status, instances] = withMemoryProtection(
      () => ({ agents: {} }),
      async (req) => {
        forwarded.push(req)

        return { ok: true }
      },
      {
        read: () => readMemoryProtection(dir),
        write: (value) => writeMemoryProtection(dir, value),
      },
      () => {
        notified++
      },
    )

    assert.equal(status().memoryProtection, true)
    assert.deepEqual(await instances({ method: 'memoryProtection', enabled: false }), {
      enabled: false,
    })
    assert.equal(status().memoryProtection, false)
    assert.equal(notified, 1)

    await assert.rejects(instances({ method: 'memoryProtection', enabled: 'yes' }))
    assert.deepEqual(await instances({ method: 'other' }), { ok: true })
    assert.deepEqual(forwarded, [{ method: 'other' }])

    writeFileSync(memoryProtectionFile(dir), '{broken')
    assert.deepEqual(readMemoryProtection(dir), { enabled: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('askReclaimIdle sends initialize then _openab/runtime/reclaim_idle', async () => {
  const listeners = new Map<string, ((event: { data?: unknown }) => void)[]>()
  const sent: Record<string, unknown>[] = []
  let closed = false
  const socket: SocketLike = {
    readyState: 1,
    send(data) {
      const msg = JSON.parse(data) as Record<string, unknown>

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

  assert.equal(await askReclaimIdle(socket), true)
  assert.equal(closed, true)
  assert.deepEqual(
    sent.map((m) => m.method),
    ['initialize', '_openab/runtime/reclaim_idle'],
  )
})

test('selectRuntimeChildTargets kills dev servers and scope orphans while protecting agent cores', () => {
  const scope = 'nuphos-openab-abc123.scope'
  const processes: HostProcess[] = [
    { pid: 1, ppid: 0, args: '/sbin/init' },
    { pid: 50, ppid: 1, args: 'node host.mjs' },
    // Claude tree: openab -> adapter -> claude -> (mcp bridge, desktop-session -> open-computer-use, bash -> vite)
    { pid: 100, ppid: 50, args: '/b/openab run -c claude/openab.toml', cgroup: `/${scope}` },
    { pid: 101, ppid: 100, args: 'node /b/adapters/claude-code/index.js', cgroup: `/${scope}` },
    { pid: 102, ppid: 101, args: 'claude --output-format stream-json', cgroup: `/${scope}` },
    {
      pid: 103,
      ppid: 102,
      args: 'node /b/adapters/claude-code/mcp-http-bridge.mjs',
      cgroup: `/${scope}`,
    },
    { pid: 104, ppid: 102, args: 'node /b/desktop-session.mjs serve', cgroup: `/${scope}` },
    {
      pid: 105,
      ppid: 104,
      args: 'python3 instabox-computer-use-proxy -- open-computer-use mcp',
      cgroup: `/${scope}`,
    },
    { pid: 106, ppid: 102, args: 'bash -c npm run dev', cgroup: `/${scope}` },
    { pid: 107, ppid: 106, args: 'node /repo/node_modules/.bin/vite', cgroup: `/${scope}` },
    // Codex multi-hop tree: openab -> codex-acp -> node codex -> codex binary -> (mcp bridge, cargo test)
    { pid: 200, ppid: 50, args: '/b/openab run -c codex/openab.toml' },
    { pid: 201, ppid: 200, args: 'node /b/adapters/codex/index.js' },
    { pid: 202, ppid: 201, args: 'node /npm/bin/codex app-server' },
    { pid: 203, ppid: 202, args: '/npm/vendor/codex app-server' },
    { pid: 204, ppid: 203, args: 'node /b/adapters/codex/mcp-http-bridge.mjs' },
    { pid: 205, ppid: 203, args: 'cargo test --workspace' },
    // Orphaned daemon reparented to systemd but still inside the openab scope
    { pid: 300, ppid: 1, args: 'node orphaned-dev-server.js', cgroup: `/user.slice/${scope}` },
    // Unrelated user process outside openab
    { pid: 400, ppid: 1, args: 'vim notes.txt', cgroup: '/user.slice/session.scope' },
  ]

  const targets = selectRuntimeChildTargets(
    processes,
    [{ pid: 100, scope }, { pid: 200 }],
    50,
  ).sort((a, b) => a - b)

  assert.deepEqual(targets, [106, 107, 205, 300])
})

test('above 80% reclaims idle workers across all providers and stops once memory is safe', async () => {
  const runtimes: RunningRuntime[] = [
    { port: 4001, authKey: 'a', controlKey: 'c1', pid: 100 },
    { port: 4002, authKey: 'b', controlKey: 'c2', pid: 200 },
  ]
  const readings = [84, 82, 79]
  const reclaimedPorts: number[] = []
  let dockerStops = 0

  const result = await enforceMemoryProtection({
    enabled: () => true,
    readMemoryPercent: async () => readings.shift() ?? 79,
    runtimes: () => runtimes,
    reclaimIdle: async (rt) => {
      reclaimedPorts.push(rt.port)

      return true
    },
    listProcesses: async () => [],
    signal: () => true,
    stopDockerContainers: async () => ++dockerStops,
    waitMs: () => Promise.resolve(),
  })

  assert.deepEqual(reclaimedPorts, [4001, 4002])
  assert.equal(result.reclaimedIdle, 2)
  assert.equal(result.killedProcesses, 0)
  assert.equal(result.stoppedContainers, 0)
  assert.equal(dockerStops, 0)
})

test('above 90% kills runtime child processes and stops Docker containers when still high', async () => {
  const runtimes: RunningRuntime[] = [{ port: 4001, authKey: 'a', controlKey: 'c1', pid: 100 }]
  // Still 93% after idle reclaim (none idle) and 91% after killing child -> stops Docker.
  const readings = [93, 91]
  const signals: [number, 'SIGTERM' | 'SIGKILL' | 0][] = []
  let dockerStops = 0

  const result = await enforceMemoryProtection({
    enabled: () => true,
    readMemoryPercent: async () => readings.shift() ?? 91,
    runtimes: () => runtimes,
    selfPid: 50,
    reclaimIdle: async () => false,
    listProcesses: async () => [
      { pid: 50, ppid: 1, args: 'node host.mjs' },
      { pid: 100, ppid: 50, args: 'openab' },
      { pid: 101, ppid: 100, args: 'adapter' },
      { pid: 102, ppid: 101, args: 'claude' },
      { pid: 103, ppid: 102, args: 'vite' },
    ],
    signal: (pid, sig) => {
      signals.push([pid, sig])

      return true
    },
    stopDockerContainers: async () => {
      dockerStops++

      return 3
    },
    waitMs: () => Promise.resolve(),
  })

  assert.deepEqual(signals, [
    [103, 'SIGTERM'],
    [103, 0],
    [103, 'SIGKILL'],
  ])
  assert.equal(result.killedProcesses, 1)
  assert.equal(result.stoppedContainers, 3)
  assert.equal(dockerStops, 1)
})

test('does nothing at 80% or when disabled in Computer Settings', async () => {
  let reclaimed = 0
  let dockerStops = 0

  for (const [enabled, percent] of [
    [true, 80],
    [false, 95],
  ] as const) {
    const result = await enforceMemoryProtection({
      enabled: () => enabled,
      readMemoryPercent: async () => percent,
      runtimes: () => [{ port: 4001, authKey: 'a', controlKey: 'c1', pid: 100 }],
      reclaimIdle: async () => {
        reclaimed++

        return true
      },
      listProcesses: async () => [],
      signal: () => true,
      stopDockerContainers: async () => ++dockerStops,
      waitMs: () => Promise.resolve(),
    })

    assert.equal(result.reclaimedIdle, 0)
    assert.equal(result.killedProcesses, 0)
    assert.equal(result.stoppedContainers, 0)
  }
  assert.equal(reclaimed, 0)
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
