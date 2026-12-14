import { Readable } from 'node:stream'

import { describe, expect, test } from 'bun:test'

import {
  CRASH_REPORT_RETENTION_MS,
  deleteExpiredCrashReportObjects,
  recordCrashReportObjects,
} from '@/lib/crash-reports'

import type { CrashReportObjectRecords } from '@/lib/crash-reports'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date('2026-12-01T00:00:00.000Z')
const DUMP = 'crash-reports/2026-12-01/report-1.dmp'
const META = 'crash-reports/2026-12-01/report-1.json'

/** In-memory stand-in for `desktop_crash_report_objects`. */
function fakeRecords() {
  const docs = new Map<string, Date>()
  const records: CrashReportObjectRecords = {
    insertMany: (items) => {
      for (const { _id, expiresAt } of items) docs.set(_id, expiresAt)

      return Promise.resolve()
    },
    find: ({ expiresAt }) => ({
      sort: () =>
        Readable.from(
          [...docs]
            .filter(([, at]) => at <= expiresAt.$lte)
            .sort(([, a], [, b]) => a.getTime() - b.getTime())
            .map(([_id, at]) => ({ _id, expiresAt: at })),
        ),
    }),
    deleteOne: ({ _id }) => {
      docs.delete(_id)

      return Promise.resolve()
    },
  }

  return { docs, records }
}

const at = (days: number) => new Date(NOW.getTime() + days * DAY_MS)

describe('crash report retention', () => {
  test('records every stored key to be deleted 7 days later', async () => {
    const { docs, records } = fakeRecords()

    await recordCrashReportObjects(records, [DUMP, META], NOW)

    expect(CRASH_REPORT_RETENTION_MS).toBe(7 * DAY_MS)
    expect([...docs]).toEqual([
      [DUMP, at(7)],
      [META, at(7)],
    ])
  })

  test('deletes expired objects by their exact key and forgets them', async () => {
    const { docs, records } = fakeRecords()
    const deleted: string[] = []

    await recordCrashReportObjects(records, [DUMP, META], NOW)
    const count = await deleteExpiredCrashReportObjects(
      records,
      (key) => Promise.resolve(deleted.push(key)),
      at(7),
    )

    expect(count).toBe(2)
    expect(deleted).toEqual([DUMP, META])
    expect(docs.size).toBe(0)
  })

  test('deletes the oldest first and a failing object does not hold up the rest', async () => {
    const { docs, records } = fakeRecords()
    const deleted: string[] = []

    await recordCrashReportObjects(records, [META], at(1))
    await recordCrashReportObjects(records, [DUMP], NOW)
    const count = await deleteExpiredCrashReportObjects(
      records,
      (key) =>
        key === DUMP
          ? Promise.reject(
              Object.assign(new Error('denied'), { $metadata: { httpStatusCode: 403 } }),
            )
          : Promise.resolve(deleted.push(key)),
      at(9),
    )

    expect(count).toBe(1)
    expect(deleted).toEqual([META])
    expect([...docs.keys()]).toEqual([DUMP])
  })

  test('leaves objects that are not yet due', async () => {
    const { docs, records } = fakeRecords()
    const deleted: string[] = []

    await recordCrashReportObjects(records, [DUMP], NOW)
    await recordCrashReportObjects(records, [META], at(1))
    const count = await deleteExpiredCrashReportObjects(
      records,
      (key) => Promise.resolve(deleted.push(key)),
      at(7.5),
    )

    expect(count).toBe(1)
    expect(deleted).toEqual([DUMP])
    expect([...docs.keys()]).toEqual([META])
  })

  test('an object that is already gone counts as deleted', async () => {
    const { docs, records } = fakeRecords()
    const missing = [
      Object.assign(new Error('missing'), { name: 'NoSuchKey' }),
      Object.assign(new Error('missing'), { name: 'Unknown', $metadata: { httpStatusCode: 404 } }),
    ]

    await recordCrashReportObjects(records, [DUMP, META], NOW)
    const count = await deleteExpiredCrashReportObjects(
      records,
      () => Promise.reject(missing.shift() ?? new Error('unexpected')),
      at(8),
    )

    expect(count).toBe(2)
    expect(docs.size).toBe(0)
  })

  test('keeps the record to retry when a delete fails for another reason', async () => {
    const { docs, records } = fakeRecords()

    await recordCrashReportObjects(records, [DUMP], NOW)
    const count = await deleteExpiredCrashReportObjects(
      records,
      () =>
        Promise.reject(Object.assign(new Error('denied'), { $metadata: { httpStatusCode: 403 } })),
      at(8),
    )

    expect(count).toBe(0)
    expect([...docs.keys()]).toEqual([DUMP])
  })
})
