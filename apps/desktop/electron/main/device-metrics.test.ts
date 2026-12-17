import assert from 'node:assert/strict'
import { statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { test } from 'node:test'

import { noteOomKills, readDeviceMetrics } from './device-metrics.ts'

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
