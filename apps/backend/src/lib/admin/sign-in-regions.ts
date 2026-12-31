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
import { logError, logEvent } from '@/lib/observability'
import { claimRun } from '@/lib/redis'

import type { Collection } from 'mongodb'

const DAY_MS = 86_400_000
/** Messages are read in slices this long, so no query covers more than an hour of them. */
const SLICE_MS = 60 * 60_000
/** How long after midnight a day is counted: a queued message is stored when its turn starts. */
const SETTLE_MS = 3 * 60 * 60_000
const SWEEP_EVERY_MS = 60 * 60_000
const QUERY_MS = 60_000
const USER_BATCH = 5000
/** How far back a sweep looks for finished days that were never counted. */
const CATCH_UP_DAYS = 14

/** Users with no country on any session. */
export const UNKNOWN_REGION = 'unknown'

/** Exact, so a count of 1 can point to a person: keep the readers to one configured team. */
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

/**
 * Counts the last CATCH_UP_DAYS settled days that are not stored yet, one at a time. A stored
 * day never changes; one that fails is tried again on the next sweep and holds up no other.
 */
export async function recordSignInRegions(now = new Date(), count = countDay): Promise<void> {
  const latest = startOfUtcDay(new Date(now.getTime() - SETTLE_MS)).getTime()
  const days = Array.from(
    { length: CATCH_UP_DAYS },
    (_, back) => new Date(latest - (back + 1) * DAY_MS),
  )
  const stored = await signInRegionDays()
    .find({ _id: { $in: days.map(dateKey) } }, { projection: { _id: 1 } })
    .toArray()
  const counted = new Set(stored.map((day) => day._id))

  for (const start of days) {
    const date = dateKey(start)

    if (counted.has(date)) continue
    try {
      const regions = await count(start)

      await signInRegionDays().updateOne(
        { _id: date },
        { $setOnInsert: { regions, createdAt: now } },
        { upsert: true },
      )
    } catch (error) {
      logError('admin.sign_in_regions.day_failed', error, { date })
    }
  }
}

async function countDay(start: Date): Promise<RegionCount[]> {
  const end = new Date(start.getTime() + DAY_MS)
  const created = await countByCountry(await newUserIds(start, end), end)
  const active = await countByCountry(await activeUserIds(start, end), end)

  return toRegions(created, active)
}

export function startSignInRegionSweep(): () => void {
  // Only this team's administrators can read the counts.
  if (!config.signInRegionsTeamId) return () => {}
  if (!/^[0-9a-f]{24}$/.test(config.signInRegionsTeamId)) {
    logEvent('error', 'admin.sign_in_regions.invalid_team_id')

    return () => {}
  }
  let running = false
  const sweep = async () => {
    if (running) return
    running = true
    try {
      // One replica counts; the others skip this hour.
      if (await claimRun('admin:sign-in-regions', SWEEP_EVERY_MS - 60_000))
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

/**
 * Who sent a message in a Nuphos app themselves: not an agent for them, nor their MCP client or
 * CLI token. The metadata is server-written, and imported messages have none.
 */
async function activeUserIds(start: Date, end: Date): Promise<string[]> {
  const ids = new Set<string>()
  const settled = end.getTime() + SETTLE_MS

  // By `_id`, which holds the time a message was stored, so the day's reads need no index of
  // their own and do not grow with the collection.
  for (let from = start.getTime(); from < settled; from += SLICE_MS) {
    const began = performance.now()
    const rows = await agentMessages()
      .aggregate<{ _id: string }>(
        [
          {
            $match: {
              _id: { $gte: objectIdAt(new Date(from)), $lt: objectIdAt(new Date(from + SLICE_MS)) },
              role: 'user',
              'metadata.sentAt': { $gte: start.toISOString(), $lt: end.toISOString() },
              'metadata.source': 'nuphos',
              'metadata.sender.type': 'user',
              'metadata.cliTokenId': { $exists: false },
              'metadata.via': { $exists: false },
            },
          },
          { $group: { _id: '$metadata.sender.id' } },
        ],
        { maxTimeMS: QUERY_MS },
      )
      .toArray()

    for (const row of rows) ids.add(row._id)
    // Rests as long as it read, so a catch-up takes at most half of one connection's time.
    await Bun.sleep(performance.now() - began)
  }

  return [...ids].filter((id) => ObjectId.isValid(id))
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

/** Each user's country on the last-used session that has one; website sign-ins carry none. */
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
