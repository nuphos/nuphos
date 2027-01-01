import assert from 'node:assert/strict'
import fs, { statfs } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os, { homedir } from 'node:os'
import { test } from 'node:test'

import { noteOomKills, readDeviceMetrics, readHostMemory } from './device-metrics.ts'

import type { TestContext } from 'node:test'

test('the disk is the filesystem holding the home directory, as `df ~` reports it', async () => {
  const [metrics, home] = await Promise.all([readDeviceMetrics(), statfs(homedir())])

  // Only the size: the used bytes of a live disk can move between the two reads.
  assert.equal(metrics?.disk.total, home.blocks * home.bsize)
})

const vmstat = (kills: number) => `pgfault 912\noom_kill ${String(kills)}\npgmajfault 3\n`

// The same host process across a dropped tunnel: readings stop while it stalls, and the first one
// after it reconnects sees the rise.
test('an OOM kill is dated when the kernel count rises between readings, not on the first', () => {
  const first = noteOomKills({}, vmstat(2), '2026-11-21T08:00:00.000Z')

  // Kills from before the host started have no time it could honestly give.
  assert.deepEqual(first, { count: 2, at: undefined })
  // Only slow, nothing killed: a dropped tunnel alone says nothing about memory.
  const same = noteOomKills(first, vmstat(2), '2026-11-21T08:05:00.000Z')

  assert.equal(same.at, undefined)
  const killed = noteOomKills(same, vmstat(3), '2026-11-21T08:09:00.000Z')

  assert.deepEqual(killed, { count: 3, at: '2026-11-21T08:09:00.000Z' })
  assert.equal(noteOomKills(killed, vmstat(3), '2026-11-21T09:00:00.000Z').at, killed.at)
})

test('an unreadable or count-less vmstat keeps what was seen', () => {
  const seen = { count: 4, at: '2026-11-21T08:09:00.000Z' }

  assert.equal(noteOomKills(seen, '', '2026-11-21T09:00:00.000Z'), seen)
  assert.equal(noteOomKills(seen, 'pgfault 1\n', '2026-11-21T09:00:00.000Z'), seen)
})

const MIB = 1024 ** 2

/** A Linux machine with 32 GiB, 4 GiB of it available, and these files in `/sys/fs/cgroup`. */
function busyMachine(t: TestContext, cgroup: Record<string, string>) {
  const platform = process.platform
  const files: Record<string, string> = {
    '/proc/meminfo': `MemAvailable: ${String(4 * 1024 ** 2)} kB\n`,
  }

  for (const [name, text] of Object.entries(cgroup)) files[`/sys/fs/cgroup/${name}`] = text
  Object.defineProperty(process, 'platform', { value: 'linux' })
  t.mock.method(os, 'totalmem', () => 32 * 1024 * MIB)
  t.mock.method(fs, 'readFile', async (path: string) => {
    if (files[path] === undefined) throw new Error(`ENOENT: ${path}`)

    return files[path]
  })
  syncBuiltinESMExports()
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
}

const memoryStat = (cache: number) =>
  `anon 1\nfile ${String(cache)}\ninactive_anon 1\ninactive_file ${String(cache / 2)}\nactive_file ${String(cache / 4)}\nslab_reclaimable ${String(cache / 4)}\nslab 9\n`

test('an idle container with a memory limit does not read the busy machine around it', async (t) => {
  busyMachine(t, {
    'memory.max': `${String(2048 * MIB)}\n`,
    'memory.current': `${String(80 * MIB)}\n`,
    'memory.stat': memoryStat(0),
  })

  assert.deepEqual(await readHostMemory(), { used: 80 * MIB, total: 2048 * MIB })
})

test('a container near its memory limit reads near full, without the cache the kernel can take back', async (t) => {
  busyMachine(t, {
    'memory.max': `${String(2048 * MIB)}\n`,
    'memory.current': `${String(2040 * MIB)}\n`,
    'memory.stat': memoryStat(100 * MIB),
  })

  assert.deepEqual(await readHostMemory(), { used: 1940 * MIB, total: 2048 * MIB })
})

test('without a limit below the memory of the machine, the whole machine is read', async (t) => {
  const machine = { used: 28 * 1024 * MIB, total: 32 * 1024 * MIB }

  const cgroups: Record<string, string>[] = [
    {},
    { 'memory.max': 'max\n' },
    { 'memory.max': `${String(64 * 1024 * MIB)}\n` },
  ]

  for (const cgroup of cgroups)
    await t.test(JSON.stringify(cgroup), async (each) => {
      busyMachine(each, cgroup)
      assert.deepEqual(await readHostMemory(), machine)
    })
})
