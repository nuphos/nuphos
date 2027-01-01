import { execFile } from 'node:child_process'
import { readFile, statfs } from 'node:fs/promises'
import { cpus, freemem, homedir, totalmem } from 'node:os'
import { promisify } from 'node:util'

import type { DeviceMetrics } from '../../src/api/device-types.ts'

function cpuTimes() {
  return cpus().reduce(
    (sum, cpu) => ({
      idle: sum.idle + cpu.times.idle,
      total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0),
    }),
    { idle: 0, total: 0 },
  )
}

/**
 * When the kernel's OOM kill count (`oom_kill` in /proc/vmstat: every OOM kill since boot, under
 * any limit) last rose between two readings of this host process. The kernel writes it, so a
 * command's output cannot fake it; a host that was only slow to answer leaves it alone. The
 * first reading is the baseline, so kills before this host started (or before a reboot) are not
 * dated; a host that keeps running through a dropped tunnel dates them on its next reading.
 */
export function noteOomKills(
  seen: { count?: number; at?: string },
  vmstat: string,
  now: string,
): { count?: number; at?: string } {
  const count = Number(/^oom_kill (\d+)$/mu.exec(vmstat)?.[1] ?? Number.NaN)

  if (!Number.isFinite(count)) return seen
  if (seen.count !== undefined && count > seen.count) return { count, at: now }

  return { count, at: seen.at }
}

let oomKills: { count?: number; at?: string } = {}

let sample: { at: number; value: Promise<DeviceMetrics | null>; pending: boolean } | undefined

/**
 * A container's memory measured against its own limit, or null without one. Only a container has
 * `memory.max` at this path: the machine's root cgroup has no such file. File cache and slab the
 * kernel can take back count as available, as they do in the machine's `MemAvailable`.
 */
async function readContainerMemory(machineTotal: number) {
  const total = Number(await readFile('/sys/fs/cgroup/memory.max', 'utf8').catch(() => 'max'))

  if (!(total > 0 && total < machineTotal)) return null
  const [current, stat] = await Promise.all([
    readFile('/sys/fs/cgroup/memory.current', 'utf8'),
    readFile('/sys/fs/cgroup/memory.stat', 'utf8'),
  ])
  let used = Number(current)

  for (const [, bytes] of stat.matchAll(/^(?:(?:in)?active_file|slab_reclaimable) (\d+)$/gmu))
    used -= Number(bytes)

  return { used: Math.max(0, Math.min(total, used)), total }
}

/** Reads memory in bytes, of the container when it has a limit, without sleeping for a CPU delta. */
export async function readHostMemory(): Promise<{ used: number; total: number }> {
  const total = totalmem()
  let available = freemem()

  if (process.platform === 'linux') {
    const container = await readContainerMemory(total)

    if (container) return container
    const mem = await readFile('/proc/meminfo', 'utf8')
    const match = /^MemAvailable:\s+(\d+)/mu.exec(mem)

    if (match) available = Number(match[1]) * 1024
  }
  if (process.platform === 'darwin') {
    const { stdout } = await promisify(execFile)('/usr/bin/vm_stat', [], {
      timeout: 2_000,
      maxBuffer: 16_384,
    })
    const pageSize = Number(/page size of (\d+) bytes/u.exec(stdout)?.[1])
    const pages = (name: string) =>
      Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'mu').exec(stdout)?.[1] ?? 0)

    if (pageSize > 0)
      available = (pages('free') + pages('inactive') + pages('speculative')) * pageSize
  }

  return { used: Math.max(0, Math.min(total, total - available)), total }
}

/** Host memory used percentage (0-100), or null when unreadable. */
export async function readHostMemoryPercent(): Promise<number | null> {
  try {
    const { used, total } = await readHostMemory()

    return total > 0 ? (used / total) * 100 : null
  } catch {
    return null
  }
}

/** Shared by the tunnel's 5-second report and this computer's own devices list; one sample per 5 seconds. */
export function readDeviceMetrics(): Promise<DeviceMetrics | null> {
  if (sample && (sample.pending || Date.now() - sample.at < 5_000)) return sample.value
  const value = (async () => {
    const before = cpuTimes()

    await new Promise((resolve) => setTimeout(resolve, 500))
    const after = cpuTimes()
    const delta = after.total - before.total

    if (delta <= 0) return null
    const memory = await readHostMemory()

    if (process.platform === 'linux') {
      const vmstat = await readFile('/proc/vmstat', 'utf8').catch(() => '')

      oomKills = noteOomKills(oomKills, vmstat, new Date().toISOString())
    }
    // The disk the work lands on: the one holding the home directory, as `df ~` shows it.
    const disk = await statfs(homedir())

    return {
      sampledAt: new Date().toISOString(),
      cpuPercent: Math.max(0, Math.min(100, (1 - (after.idle - before.idle) / delta) * 100)),
      memory,
      disk: { used: (disk.blocks - disk.bfree) * disk.bsize, total: disk.blocks * disk.bsize },
      ...(oomKills.at ? { oomKilledAt: oomKills.at } : {}),
    }
  })().catch(() => null)

  const next = { at: Date.now(), value, pending: true }

  sample = next
  void value.then((result) => {
    next.pending = false
    if (!result) next.at = Date.now()
  })

  return value
}
