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

const userId = '64f1a2b3c4d5e6f7a8b9c0d2'
const teamId = '64f1a2b3c4d5e6f7a8b9c0f1'
const before = { s3: { ...config.skillsStore.s3 }, cacheDir: config.skillsStore.cacheDir }
let mode: 'answers' | 'stalls' | 'fails' | 'two slow pages' = 'answers'
let requests = 0
let skill = 'report'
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

const list = (prefix: string) =>
  `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${prefix}${skill}/SKILL.md</Key><ETag>"${skill}"</ETag><Size>9</Size></Contents></ListBucketResult>`
const server = createServer((req, res) => {
  requests += 1
  if (mode === 'stalls') return
  if (mode === 'fails') {
    res.writeHead(403).end()

    return
  }
  const query = new URL(req.url ?? '/', 'http://localhost').searchParams
  const prefix = query.get('prefix')

  if (mode === 'two slow pages' && prefix !== null) {
    const last = query.has('continuation-token')
    const page = last ? list(prefix) : '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>2</NextContinuationToken></ListBucketResult>'

    setTimeout(() => res.end(page), 1_800)

    return
  }

  res.end(
    prefix === null
      ? '---\nname: x\ndescription: Write a review.\n---\n'
      : list(prefix),
  )
})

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
  bot = `bot-${String(bots++)}`
})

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
  expect(requests).toBe(1)

  mode = 'answers'
  expect((await turn()).text).toContain('- report: Write a review.')
}, 20_000)

test('a long list that storage answers page by page is not started again', async () => {
  mode = 'two slow pages'
  requests = 0
  expect((await turn()).text).toBe('Earlier')
  // Joins the same sync, which has one page to go.
  expect((await turn()).text).toContain('- report: ')
  // Two pages and one file.
  expect(requests).toBe(3)
}, 20_000)

test('a turn uses the cached list while storage does not answer', async () => {
  await turn()
  mode = 'stalls'
  skill = 'newer'
  const stalled = await turn()

  expect(stalled.text).toContain('- report: ')
  expect(stalled.ms).toBeLessThan(4_500)

  mode = 'answers'
  const { text } = await turn()

  expect(text).toContain('- newer: ')
  expect(text).not.toContain('- report: ')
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
