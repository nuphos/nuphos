import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { beforeEach, mock, test } from 'node:test'

import { openField, sealField } from './envelope.ts'

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const KEY = Buffer.alloc(32, 0x11)

type Given = { id: string; revision: string; sealed?: string[]; checked?: string }
type Row = {
  id: string
  for: string
  texts: string[]
  copy?: { id: string; sealed: string[] }
  checked?: boolean
}

// The backend: its records, and what it keeps of the copies given for them.
let rows: Row[] = []
let keep = (given: string[], _id: string) => given
let posts = 0
let offline = false
let account = new AbortController()

mock.module('../account-request.ts', {
  namedExports: { signedIn: async () => ({ signal: account.signal }) },
})
mock.module('./held-keys.ts', { namedExports: { keysFor: async () => new Map([[1, KEY]]) } })
mock.module('../atlas/client.ts', {
  namedExports: {
    call: async (method: string, url: string, body?: { records: Given[] }) => {
      if (offline) throw new Error('offline')
      if (method === 'GET') {
        const skip = new URL(url, 'https://atlas.test').searchParams.getAll('skip')
        const waiting = rows.filter((row) => !row.checked)

        return {
          conversations: new Set(waiting.map((row) => row.for)).size,
          records: waiting
            .filter((row) => !skip.includes(row.id))
            .slice(0, 2)
            .map(({ checked: _checked, ...row }) => ({ ...row, revision: `of ${row.id}` })),
        }
      }
      posts += 1
      for (const { id, sealed, checked } of body?.records ?? []) {
        const row = rows.find((one) => one.id === id)!

        if (sealed) row.copy = { id: randomUUID(), sealed: keep(sealed, id) }
        else row.checked = row.copy?.id === checked
      }

      return { saved: body?.records.length }
    },
  },
})

const { sealOlder } = await import('./older.ts')
const warnings: unknown[][] = []

mock.method(console, 'warn', (...words: unknown[]) => void warnings.push(words))

beforeEach(() => {
  rows = ['a', 'b', 'c'].map((id) => ({
    id,
    for: id === 'c' ? 'session-2' : 'session-1',
    texts: [`first of ${id}`, `second of ${id}`],
  }))
  keep = (given) => given
  posts = 0
  offline = false
  account = new AbortController()
  warnings.length = 0
})

const at = (recordId: string, field: string) =>
  ({ teamId: TEAM, kind: 'message', recordId, field }) as const
const opened = (row: Row, field: string) =>
  row.copy?.sealed.map((one) => openField(() => KEY, at(row.for, field), one))

test('seals every older text, opens what was stored and says it reads the same', async () => {
  await sealOlder(TEAM)

  for (const row of rows) {
    assert.deepEqual(opened(row, 'older'), row.texts)
    assert.equal(row.checked, true)
    assert.throws(() => opened(row, 'text'))
  }
  assert.deepEqual(warnings, [])
})

test('goes on from the copies that are stored already', async () => {
  const sealed = rows[0].texts.map((text) => sealField(KEY, 1, at('session-1', 'older'), text))

  rows[0].copy = { id: randomUUID(), sealed }
  await sealOlder(TEAM)
  assert.equal(rows[0].copy.sealed, sealed)
  assert.ok(rows.every((row) => row.checked))
})

test('a stored copy that reads otherwise is made again, and never said to be right', async () => {
  const other = sealField(KEY, 1, at('session-1', 'older'), 'other words')

  rows[0].copy = { id: randomUUID(), sealed: [other, other] }
  await sealOlder(TEAM)
  assert.deepEqual(opened(rows[0], 'older'), rows[0].texts)

  rows.forEach((row) => Object.assign(row, { copy: undefined, checked: false }))
  keep = (given) => given.map(() => other)
  account = new AbortController()
  await sealOlder(TEAM)
  assert.ok(rows.every((row) => !row.checked))
  assert.equal(warnings.length, 1)
})

test('a record that never reads right is left, and the others are finished', async () => {
  const other = sealField(KEY, 1, at('session-1', 'older'), 'other words')

  keep = (given, id) => (id === 'a' ? [other, other] : given)
  await sealOlder(TEAM)
  assert.deepEqual(
    rows.map((row) => Boolean(row.checked)),
    [false, true, true],
  )
  assert.equal(warnings.length, 1)

  // The next run tries it again.
  keep = (given) => given
  await sealOlder(TEAM)
  assert.ok(rows.every((row) => row.checked))
})

test('runs once for a sign-in, and again after one that failed', async () => {
  offline = true
  await sealOlder(TEAM)
  assert.equal(warnings.length, 1)

  offline = false
  await Promise.all([sealOlder(TEAM), sealOlder(TEAM)])
  assert.ok(rows.every((row) => row.checked))
  const once = posts

  rows[0].checked = false
  await sealOlder(TEAM)
  assert.equal(posts, once)

  account = new AbortController()
  await sealOlder(TEAM)
  assert.equal(rows[0].checked, true)
})
