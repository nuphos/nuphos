// The team's usage summed per 15-minute slot and per value of every dimension a record
// carries, so a month is read from one row per slot and group instead of four records per
// model call. Every time zone's hours and days start on a quarter hour, so a slot falls inside
// one hour, day and week of any of them, and a slot reads exactly as its records would.
import { db } from '@/lib/db'
import { logError } from '@/lib/observability'

import { agentTokenUsage } from './token-usage-db'
import { KIND_TOKEN_SUMS } from './usage-aggregation'

import type { Document } from 'mongodb'

const SLOT_MS = 15 * 60_000
// A slot is summed once no record can still land in it; the time since is read from records.
const SETTLE_MS = 60 * 60_000
// One summing pass covers at most a day, so a long first read keeps the days it finished.
const PASS_MS = 24 * 60 * 60_000

const SLOTS = 'agent_token_usage_slots'

/** A slot's key, under `_id`. A dimension the records did not carry is absent, as on them. */
export type UsageSlotKey = {
  teamId: string
  at: Date
  member?: string
  provider: string
  modelId: string
  runtimeId?: string
  deviceId?: string
  triggerId?: string
  turnSource?: string
  finishReason?: string
  sessionId: string
}

type UsageSlot = {
  _id: UsageSlotKey
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
}

// The one span of time whose slots are summed, per team.
type SlotSpan = { _id: string; from: Date; to: Date }

export const usageSlots = () => db().collection<UsageSlot>(SLOTS)
const slotSpans = () => db().collection<SlotSpan>('agent_token_usage_slot_spans')

export async function setupUsageSlotIndexes(): Promise<void> {
  await usageSlots().createIndex({ '_id.teamId': 1, '_id.at': 1 }, { background: true })
}

/** Records, once matched, summed into slots. */
export const SLOT_STAGES: Document[] = [
  {
    $group: {
      _id: {
        teamId: '$teamId',
        at: { $dateTrunc: { date: '$createdAt', unit: 'minute', binSize: 15 } },
        // The sender; rows from before senders were recorded fall back to the owner.
        member: { $ifNull: ['$actorUserId', '$userId'] },
        provider: '$provider',
        modelId: '$modelId',
        runtimeId: '$runtimeId',
        deviceId: '$deviceId',
        triggerId: '$triggerId',
        turnSource: '$turnSource',
        finishReason: '$finishReason',
        sessionId: '$sessionId',
      },
      ...KIND_TOKEN_SUMS,
      reasoningTokens: {
        $sum: {
          $cond: [{ $eq: ['$kind', 'thinking'] }, { $ifNull: ['$tokens.reasoningTokens', 0] }, 0],
        },
      },
    },
  },
]

/** The team's usage in [from, to) as slots: those summed so far, and its records for the rest.
 *  Slots it has not summed yet are summed in the background for the next read. */
export async function usageSlotStages(teamId: string, from: Date, to: Date): Promise<Document[]> {
  // A range inside one slot has no whole slot, and is read from records alone.
  const start = Math.min(Math.ceil(from.getTime() / SLOT_MS) * SLOT_MS, to.getTime())
  const settled = Math.floor((Date.now() - SETTLE_MS) / SLOT_MS) * SLOT_MS
  const end = Math.max(start, Math.min(Math.floor(to.getTime() / SLOT_MS) * SLOT_MS, settled))
  const span = await slotSpans().findOne({ _id: teamId })
  // The summed slots this read uses: where [start, end) meets the span, else none.
  const lo = span ? Math.min(end, Math.max(start, span.from.getTime())) : end
  const hi = span ? Math.max(lo, Math.min(end, span.to.getTime())) : end

  if (end > start && (lo > start || hi < end))
    void sumUsageSlots(teamId, new Date(start), new Date(end)).catch((error: unknown) => {
      logError('agent.usage_slots.sum_failed', error, { team_id: teamId })
    })

  // Everything outside the summed slots, a cut slot included, is read from records.
  const raw = (
    [
      [from.getTime(), lo],
      [hi, to.getTime()],
    ] as const
  ).filter(([gte, lt]) => gte < lt)

  return [
    { $match: { '_id.teamId': teamId, '_id.at': { $gte: new Date(lo), $lt: new Date(hi) } } },
    ...(raw.length
      ? [
          {
            $unionWith: {
              coll: agentTokenUsage().collectionName,
              pipeline: [
                {
                  $match: {
                    $or: raw.map(([gte, lt]) => ({
                      teamId,
                      createdAt: { $gte: new Date(gte), $lt: new Date(lt) },
                    })),
                  },
                },
                ...SLOT_STAGES,
              ],
            },
          },
        ]
      : []),
  ]
}

// The team's summing run in this process, so parallel reads start one between them.
const running = new Map<string, Promise<void>>()

/** Sum the team's slots in [from, to); joins the run already summing the team's slots. */
export function sumUsageSlots(teamId: string, from: Date, to: Date): Promise<void> {
  const current = running.get(teamId)

  if (current) return current
  const run = extendSpan(teamId, from, to).finally(() => running.delete(teamId))

  running.set(teamId, run)

  return run
}

// Grow the team's span to [from, to) a pass at a time. Each pass sums whole slots next to the
// span, then moves its edge only if no one else moved it; re-summing a slot replaces it whole.
async function extendSpan(teamId: string, from: Date, to: Date): Promise<void> {
  for (;;) {
    const span = await slotSpans().findOne({ _id: teamId })
    let pass: [Date, Date]

    if (!span) pass = [from, new Date(Math.min(to.getTime(), from.getTime() + PASS_MS))]
    else if (from < span.from)
      pass = [new Date(Math.max(from.getTime(), span.from.getTime() - PASS_MS)), span.from]
    else if (to > span.to)
      pass = [span.to, new Date(Math.min(to.getTime(), span.to.getTime() + PASS_MS))]
    else return

    await agentTokenUsage()
      .aggregate([
        { $match: { teamId, createdAt: { $gte: pass[0], $lt: pass[1] } } },
        ...SLOT_STAGES,
        { $merge: { into: SLOTS, whenMatched: 'replace', whenNotMatched: 'insert' } },
      ])
      .toArray()
    if (!span)
      await slotSpans().updateOne(
        { _id: teamId },
        { $setOnInsert: { from: pass[0], to: pass[1] } },
        { upsert: true },
      )
    else if (from < span.from)
      await slotSpans().updateOne({ _id: teamId, from: span.from }, { $set: { from: pass[0] } })
    else await slotSpans().updateOne({ _id: teamId, to: span.to }, { $set: { to: pass[1] } })
  }
}

/** Forget every summed slot, after records already summed were rewritten. Reads sum them again. */
export async function clearUsageSlots(): Promise<void> {
  await slotSpans().deleteMany({})
  await usageSlots().deleteMany({})
}
