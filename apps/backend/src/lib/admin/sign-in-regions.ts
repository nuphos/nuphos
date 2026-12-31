// New and active users per UTC day and sign-in region: the country already on their sign-in
// sessions. It is where a sign-in came from, not where someone lives: a VPN changes it.
// Sessions are deleted at sign-out, so each finished day is counted once and only counts are kept.
// A day counted late has more people under `unknown`: those who signed out in between.
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { agentMessages } from '@/lib/agent/db/shared'
import { db } from '@/lib/db'
import { userSessions } from '@/lib/identity/sessions'
import { users } from '@/lib/identity/shared'
import { logError } from '@/lib/observability'

import type { Collection } from 'mongodb'

const DAY_MS = 86_400_000
const SWEEP_EVERY_MS = 60 * 60_000
const QUERY_MS = 60_000
const USER_BATCH = 5000
/** How far back a sweep looks for finished days that were never counted. */
const CATCH_UP_DAYS = 14

/** Users with no country on any session. */
export const UNKNOWN_REGION = 'unknown'

/** Exact, so a count of 1 can point to a person: keep the readers to the admin team. */
type RegionCount = { country: string; newUsers: number; activeUsers: number }

export type SignInRegionRow = RegionCount & { date: string }

type SignInRegionDay = { _id: string; regions: RegionCount[]; createdAt: Date }

export const signInRegionDays = (): Collection<SignInRegionDay> =>
  db().collection<SignInRegionDay>('sign_in_region_days')

const dateKey = (date: Date) => date.toISOString().slice(0, 10)
const startOfUtcDay = (date: Date) => new Date(Math.floor(date.getTime() / DAY_MS) * DAY_MS)

/** Finished days only, oldest first; a day that was never counted is absent, not zero. */
export async function listSignInRegions(
  days: number,
  now = new Date(),
): Promise<SignInRegionRow[]> {
  const since = dateKey(new Date(startOfUtcDay(now).getTime() - days * DAY_MS))
  const stored = await signInRegionDays()
    .find({ _id: { $gte: since } })
    .sort({ _id: 1 })
    .toArray()

  return stored.flatMap(({ _id: date, regions }) =>
    regions.map(({ country, newUsers, activeUsers }) => ({ date, country, newUsers, activeUsers })),
  )
}

/** Counts the last CATCH_UP_DAYS finished days that are not stored yet; a stored day never changes. */
export async function recordSignInRegions(now = new Date()): Promise<void> {
  const today = startOfUtcDay(now).getTime()
  // Newest first, so a failure on an old day does not hold up yesterday.
  const days = Array.from(
    { length: CATCH_UP_DAYS },
    (_, back) => new Date(today - (back + 1) * DAY_MS),
  )
  const stored = await signInRegionDays()
    .find({ _id: { $in: days.map(dateKey) } }, { projection: { _id: 1 } })
    .toArray()
  const counted = new Set(stored.map((day) => day._id))

  for (const start of days) {
    if (!counted.has(dateKey(start))) await recordDay(start, now)
  }
}

async function recordDay(start: Date, now: Date): Promise<void> {
  const end = new Date(start.getTime() + DAY_MS)
  const [created, active] = await Promise.all([
    newUserIds(start, end).then((ids) => countByCountry(ids, end)),
    activeUserIds(start, end).then((ids) => countByCountry(ids, end)),
  ])

  // Every replica sweeps; the first result stands.
  await signInRegionDays().updateOne(
    { _id: dateKey(start) },
    { $setOnInsert: { regions: toRegions(created, active), createdAt: now } },
    { upsert: true },
  )
}

export function startSignInRegionSweep(): () => void {
  // Only this team's administrators can read the counts.
  if (!config.admin.teamId) return () => {}
  let running = false
  const sweep = async () => {
    if (running) return
    running = true
    try {
      await recordSignInRegions()
    } catch (error) {
      logError('admin.sign_in_regions.record_failed', error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void sweep(), SWEEP_EVERY_MS)

  timer.unref()
  void sweep()

  return () => {
    clearInterval(timer)
  }
}

async function newUserIds(start: Date, end: Date): Promise<string[]> {
  const rows = await users()
    .find(
      { _id: { $gte: objectIdAt(start), $lt: objectIdAt(end) } },
      { projection: { _id: 1 }, maxTimeMS: QUERY_MS },
    )
    .toArray()

  return rows.map((row) => row._id.toHexString())
}

/** Who sent a message in Nuphos themselves. The sender is server-written; an agent's is not theirs. */
async function activeUserIds(start: Date, end: Date): Promise<string[]> {
  const rows = await agentMessages()
    .aggregate<{ _id: string }>(
      [
        {
          $match: {
            // Bounds the scan; a rewritten transcript gets new ids, so sentAt decides the day.
            _id: { $gte: objectIdAt(start) },
            role: 'user',
            'metadata.sentAt': { $gte: start.toISOString(), $lt: end.toISOString() },
            'metadata.source': 'nuphos',
            'metadata.sender.type': 'user',
          },
        },
        { $group: { _id: '$metadata.sender.id' } },
      ],
      { maxTimeMS: QUERY_MS },
    )
    .toArray()

  return rows.map((row) => row._id).filter((id) => ObjectId.isValid(id))
}

/** Leaves out deleted accounts and those with usage data off on any installation. */
async function countByCountry(userIds: string[], end: Date): Promise<Map<string, number>> {
  const counts = new Map<string, number>()

  for (let at = 0; at < userIds.length; at += USER_BATCH) {
    const counted = await users()
      .find(
        {
          _id: { $in: userIds.slice(at, at + USER_BATCH).map((id) => new ObjectId(id)) },
          deletedAt: { $exists: false },
          'usageDataOffDevices.0': { $exists: false },
        },
        { projection: { _id: 1 }, maxTimeMS: QUERY_MS },
      )
      .toArray()
    const ids = counted.map((user) => user._id.toHexString())
    const countries = await countriesOf(ids, end)

    for (const id of ids) {
      const country = countries.get(id) ?? UNKNOWN_REGION

      counts.set(country, (counts.get(country) ?? 0) + 1)
    }
  }

  return counts
}

/** Each user's country on the session used last; sign-ins through the website carry none. */
async function countriesOf(userIds: string[], end: Date): Promise<Map<string, string>> {
  const rows = await userSessions()
    .aggregate<{ _id: string; country: string }>(
      [
        {
          $match: {
            userId: { $in: userIds },
            createdAt: { $lt: end },
            country: { $type: 'string', $ne: '' },
          },
        },
        { $sort: { lastUsedAt: -1 } },
        { $group: { _id: '$userId', country: { $first: '$country' } } },
      ],
      { maxTimeMS: QUERY_MS },
    )
    .toArray()

  return new Map(rows.map((row) => [row._id, row.country]))
}

function toRegions(
  created: ReadonlyMap<string, number>,
  active: ReadonlyMap<string, number>,
): RegionCount[] {
  const countries = new Set([...created.keys(), ...active.keys()])

  // Always there, last, so a day with nobody still has a row.
  countries.delete(UNKNOWN_REGION)

  return [...[...countries].sort((a, b) => a.localeCompare(b)), UNKNOWN_REGION].map((country) => ({
    country,
    newUsers: created.get(country) ?? 0,
    activeUsers: active.get(country) ?? 0,
  }))
}

function objectIdAt(date: Date): ObjectId {
  return ObjectId.createFromTime(Math.floor(date.getTime() / 1000))
}
