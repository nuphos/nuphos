// The real S3 client against a local server, which can accept a request and never answer it.
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'

import { config } from '@/config'
import { useDb } from '@/lib/test/doubles/db'

import { withBotSkillsNote } from './bot-skills-note'

import type * as dbActual from '@/lib/db'
import type { ServerResponse } from 'node:http'

const userId = '64f1a2b3c4d5e6f7a8b9c0d2'
const teamId = '64f1a2b3c4d5e6f7a8b9c0f1'
const before = { s3: { ...config.skillsStore.s3 }, cacheDir: config.skillsStore.cacheDir }
let mode: 'answers' | 'stalls' | 'fails' | 'half' = 'answers'
let requests = 0
const held: (() => void)[] = []
let skill = 'report'
let second = ''
let bot = ''
let bots = 0

useDb({
  db: (() => ({
    collection: () => ({
      findOne: ({ sessionId }: Record<string, unknown>) =>
        Promise.resolve({ userId, teamId, sessionId, avatar: 'a' }),
    }),
  })) as unknown as typeof dbActual.db,
})

const entry = (prefix: string, name: string) =>
  `<Contents><Key>${prefix}${name}/SKILL.md</Key><ETag>"${name}"</ETag><Size>9</Size></Contents>`
const list = (prefix: string) =>
  `<ListBucketResult><IsTruncated>false</IsTruncated>${[skill, second]
    .filter(Boolean)
    .map((name) => entry(prefix, name))
    .join('')}</ListBucketResult>`
const server = createServer((req, res) => {
  requests += 1
  // 'half' answers the list and the first skill's file, and holds the second one's.
  if (mode === 'stalls' || (mode === 'half' && req.url?.includes(`/${second}/SKILL.md`)))
    held.push(() => {
      answer(req.url ?? '/', res)
    })
  else answer(req.url ?? '/', res)
})

function answer(url: string, res: ServerResponse) {
  if (mode === 'fails') {
    res.writeHead(403).end()

    return
  }
  const query = new URL(url, 'http://localhost').searchParams
  const prefix = query.get('prefix')

  res.end(prefix === null ? '---\nname: x\ndescription: Write a review.\n---\n' : list(prefix))
}

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }

  Object.assign(config.skillsStore.s3, {
    bucket: 'skills',
    accessKeyId: 'fixture',
    secretAccessKey: 'fixture',
    endpoint: `http://127.0.0.1:${String(port)}`,
  })
  Object.assign(config.skillsStore, { cacheDir: await fs.mkdtemp(path.join(tmpdir(), 'stall-')) })
})

afterAll(async () => {
  await fs.rm(config.skillsStore.cacheDir, { recursive: true, force: true })
  Object.assign(config.skillsStore.s3, before.s3)
  Object.assign(config.skillsStore, { cacheDir: before.cacheDir })
  server.closeAllConnections()
  server.close()
})

beforeEach(() => {
  mode = 'answers'
  skill = 'report'
  second = ''
  bot = `bot-${String(bots++)}`
})

/** Storage works again, or fails. The requests it held get that answer now. */
function release(next: typeof mode) {
  mode = next
  for (const late of held.splice(0)) late()
}

async function turn() {
  const started = Date.now()
  const text = await withBotSkillsNote(
    { turnContext: 'Earlier', endpoint: {}, sessionId: bot, teamId },
    userId,
  )

  return { text, ms: Date.now() - started }
}

test('storage that never answers does not hold the turn, and the next one gets the list', async () => {
  mode = 'stalls'
  requests = 0
  const together = await Promise.all([turn(), turn()])

  for (const { text, ms } of together) {
    expect(text).toBe('Earlier')
    expect(ms).toBeLessThan(4_500)
  }
  // Both turns share one sync.
  expect(requests).toBe(1)

  release('answers')
  expect((await turn()).text).toContain('- report: Write a review.')
}, 20_000)

test('a turn uses the cached list while storage does not answer', async () => {
  await turn()
  mode = 'stalls'
  skill = 'newer'
  const stalled = await turn()

  expect(stalled.text).toContain('- report: ')
  expect(stalled.ms).toBeLessThan(4_500)

  release('answers')
  const { text } = await turn()

  expect(text).toContain('- newer: ')
  expect(text).not.toContain('- report: ')
}, 20_000)

test('a first sync that is only half done leaves no list, not a part of one', async () => {
  mode = 'half'
  second = 'summary'
  const { text, ms } = await turn()

  expect(held).toHaveLength(1)
  expect(text).toBe('Earlier')
  expect(ms).toBeLessThan(4_500)

  release('answers')
  const next = (await turn()).text

  expect(next).toContain('- report: ')
  expect(next).toContain('- summary: ')
}, 20_000)

test('a sync that fails after the turn went on is not an unhandled error', async () => {
  const unhandled: unknown[] = []
  const note = (error: unknown) => unhandled.push(error)

  process.on('unhandledRejection', note)
  mode = 'stalls'
  await turn()
  expect(held).toHaveLength(1)
  release('fails')
  // No other turn waits for this sync, so nothing else takes its failure.
  await Bun.sleep(200)
  process.off('unhandledRejection', note)
  expect(unhandled).toEqual([])
  mode = 'answers'
  expect((await turn()).text).toContain('- report: ')
}, 20_000)

test('a storage error still leaves the cached list, or none, at once', async () => {
  mode = 'fails'
  expect((await turn()).text).toBe('Earlier')
  mode = 'answers'
  await turn()
  mode = 'fails'
  const { text, ms } = await turn()

  expect(text).toContain('- report: ')
  expect(ms).toBeLessThan(2_000)
}, 20_000)
