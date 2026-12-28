import { promises as fs } from 'node:fs'
import path from 'node:path'

import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'

import * as store from './skills-s3'
import { getScopeCacheDir, syncScope } from './sync'

import type { SkillS3Object, SkillsS3Client } from './skills-s3'

const root = `teams/sync-wait-${String(Date.now())}`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let runs = 0
let scope = ''
let lists = 0
let fetched = 0
let content = ''
let list: () => Promise<SkillS3Object[]>
let fetchMs = 0

const object = (name: string, etag: string): SkillS3Object => ({
  key: `${scope}/skills/${name}/SKILL.md`,
  etag,
  size: 1,
  lastModified: new Date(0),
})
// It takes no notice of the abort signal, so an answer can come after the sync was stopped.
const fake = {
  listUnderPrefix: () => {
    lists += 1

    return list()
  },
  getObjectBody: async () => {
    fetched += 1
    const body = content

    await sleep(fetchMs)

    return Buffer.from(body)
  },
} as unknown as SkillsS3Client
const spies = [
  spyOn(store, 'isSkillsS3Configured').mockReturnValue(true),
  spyOn(store, 'getSkillsStore').mockReturnValue(fake),
]
const cached = (name: string) =>
  fs.readFile(path.join(getScopeCacheDir(scope), `skills/${name}/SKILL.md`), 'utf8')

beforeEach(() => {
  scope = `${root}-${String(runs++)}`
  lists = 0
  fetched = 0
  fetchMs = 0
  content = 'old'
})

afterAll(() => {
  for (const spy of spies) spy.mockRestore()
})

for (const late of ['answer', 'failure']) {
  test(`a late ${late} from a stopped sync changes nothing`, async () => {
    const held = Promise.withResolvers<SkillS3Object[]>()

    list = () => held.promise
    const waits = await Promise.allSettled([syncScope(scope, 40), syncScope(scope, 40)])

    for (const wait of waits)
      expect(String(wait.status === 'rejected' && wait.reason)).toContain('did not answer in time')
    expect(lists).toBe(1)

    list = () => Promise.resolve([object('a', 'new')])
    content = 'new'
    expect((await syncScope(scope, 1_000)).downloaded).toBe(1)
    expect(lists).toBe(2)

    // An unhandled rejection here fails the test run.
    if (late === 'answer') held.resolve([object('a', 'old'), object('b', 'old')])
    else held.reject(new Error('socket closed'))
    content = 'old'
    await sleep(40)
    expect(fetched).toBe(1)
    expect(await cached('a')).toBe('new')
    expect((await syncScope(scope)).skipped).toBe(1)
  })
}

test('a slow sync that storage does answer goes on after the caller stops waiting', async () => {
  fetchMs = 100
  list = () => Promise.resolve([object('a', 'e')])

  await expect(syncScope(scope, 40)).rejects.toThrow('did not answer in time')
  // Joins the same sync, with no limit of its own.
  expect((await syncScope(scope)).downloaded).toBe(1)
  expect(lists).toBe(1)
  expect(fetched).toBe(1)
  expect(await cached('a')).toBe('old')
})
