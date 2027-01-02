import { promises as fs } from 'node:fs'
import path from 'node:path'

import { afterAll, expect, spyOn, test } from 'bun:test'

import * as store from './skills-s3'
import { readScopeCache, syncScope } from './sync'

import type { SkillsS3Client } from './skills-s3'

const scope = `teams/sync-download-${String(Date.now())}`
const objects = Array.from({ length: 40 }, (_, i) => ({
  key: `${scope}/skills/s${String(i)}/SKILL.md`,
  etag: `e${String(i)}`,
  size: 1,
  lastModified: new Date(0),
}))
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let lists = 0
let fetching = 0
let peak = 0
let fetched = 0
let failing: string | undefined

// Spies, not the module registry: they are restored when this file ends.
const fake = {
  listUnderPrefix: async (prefix: string) => {
    lists += 1
    await sleep(20)

    return objects.map((object) => ({
      ...object,
      key: object.key.replace(`${scope}/`, prefix.replace(/skills\/$/u, '')),
    }))
  },
  getObjectBody: async (key: string) => {
    fetched += 1
    // Fails at once, while the others are still mid-download.
    if (key === failing) throw new Error('store unavailable')
    fetching += 1
    peak = Math.max(peak, fetching)
    await sleep(10)
    fetching -= 1

    return Buffer.from('# skill')
  },
} as unknown as SkillsS3Client
const spies = [
  spyOn(store, 'isSkillsS3Configured').mockReturnValue(true),
  spyOn(store, 'getSkillsStore').mockReturnValue(fake),
]

afterAll(() => {
  for (const spy of spies) spy.mockRestore()
})

test('a cold cache is filled with bounded parallel fetches, once per scope', async () => {
  // Three requests reach a cold pod together: they share one sync.
  const results = await Promise.all([syncScope(scope), syncScope(scope), syncScope(scope)])

  expect(lists).toBe(1)
  expect(fetched).toBe(objects.length)
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(16)
  expect(results.map((result) => result.downloaded)).toEqual([40, 40, 40])
  expect(
    await fs.readFile(path.join((await readScopeCache(scope)).dir, 'skills/s39/SKILL.md'), 'utf8'),
  ).toBe('# skill')

  // Once it has settled, the next request lists again and fetches nothing unchanged.
  expect((await syncScope(scope)).downloaded).toBe(0)
  expect(lists).toBe(2)
  expect(fetched).toBe(objects.length)
})

test('a failed download stops the sync before it answers', async () => {
  const failed = `${scope}-failing`

  failing = `${failed}/skills/s0/SKILL.md`
  fetched = 0

  await expect(syncScope(failed)).rejects.toThrow('store unavailable')
  // Nothing it started is still writing, and nothing was taken after the failure.
  expect(fetching).toBe(0)
  expect(fetched).toBeLessThanOrEqual(16)
  failing = undefined
})

test('a sync past its deadline is abandoned and logged, and the next one starts afresh', async () => {
  const stuck = `${scope}-stuck`
  const deadline = new AbortController()
  const timeout = spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const list = spyOn(fake, 'listUnderPrefix').mockImplementationOnce(
    (_prefix, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')))
      }),
  )

  try {
    const first = syncScope(stuck).catch((error: unknown) => (error as Error).message)

    // Past the time a request waits: the log must not depend on the sync ending.
    await sleep(3_100)
    expect(warn.mock.calls).toEqual([[`[skills] sync of ${stuck} still running after 3000ms`]])

    deadline.abort()
    expect(await first).toBe('aborted')
    expect(String(warn.mock.calls[1])).toContain(`[skills] sync of ${stuck} failed after `)

    expect((await syncScope(stuck)).downloaded).toBe(objects.length)
    expect(list).toHaveBeenCalledTimes(2)
  } finally {
    timeout.mockRestore()
    warn.mockRestore()
    list.mockRestore()
  }
}, 10_000)
