import { MongoServerError, ObjectId } from 'mongodb'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { logEvent } from '@/lib/observability'
import { monidRuns, monidSpend } from '@/models/monid'

export const MICRO_USD = 1_000_000
// Long enough for a late cost report to still find the month it settles into.
const KEEP_MS = 62 * 24 * 60 * 60 * 1000

/** What a run reserved: the month it came from and how much it may spend. */
export type MonidHold = { teamId: string; period: string; microUsd: number }

const periodOf = (now: Date) => now.toISOString().slice(0, 7)
const spendId = (teamId: string, period: string) => `${teamId}:${period}`

function resetsAt(period: string): Date {
  // The 1-based month of `YYYY-MM` is, as a 0-based month, the next one.
  return new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1))
}

/** The team's monthly Monid budget in micro-USD; the deployment default when the team has none. */
export async function monidMonthlyBudget(teamId: string): Promise<number> {
  const team = await teams().findOne(
    { _id: new ObjectId(teamId) },
    { projection: { monidMonthlyIncludedUsd: 1 } },
  )

  return Math.floor(
    (team?.monidMonthlyIncludedUsd ?? config.monid.defaultMonthlyIncludedUsd) * MICRO_USD,
  )
}

export async function monidUsage(teamId: string, now = new Date()) {
  const period = periodOf(now)
  const [budget, spend] = await Promise.all([
    monidMonthlyBudget(teamId),
    monidSpend().findOne({ _id: spendId(teamId, period) }),
  ])

  return {
    period,
    includedUsd: budget / MICRO_USD,
    spentUsd: (spend?.spentMicroUsd ?? 0) / MICRO_USD,
    heldUsd: (spend?.heldMicroUsd ?? 0) / MICRO_USD,
    resetsAt: resetsAt(period).toISOString(),
  }
}

/**
 * Holds up to `wantMicroUsd` of what is left of this month's budget for one run.
 * The hold is the run's `maxCost`, so a run cannot be sent for more than remains;
 * the conditional `$inc` keeps concurrent runs from holding more than the budget.
 */
export async function reserveMonidBudget(
  teamId: string,
  wantMicroUsd: number,
  now = new Date(),
): Promise<MonidHold> {
  // A maxCost of 0 would not stop a run; it would only leave it unpaid for.
  if (wantMicroUsd < 1) {
    throw new AppError(
      402,
      'monid_max_cost_too_low',
      'A run needs a maxCost of at least $0.000001.',
    )
  }
  const budget = await monidMonthlyBudget(teamId)

  if (budget <= 0) {
    throw new AppError(402, 'monid_not_included', "Monid is not included in this team's plan.")
  }
  const period = periodOf(now)
  const _id = spendId(teamId, period)
  const exhausted = () => {
    const resets = resetsAt(period).toISOString()

    return new AppError(
      402,
      'monid_budget_exhausted',
      `This team has used its included Monid budget for ${period}. It resets on ${resets.slice(0, 10)} UTC.`,
      { resetsAt: resets },
    )
  }

  try {
    await monidSpend().updateOne(
      { _id },
      {
        $setOnInsert: {
          teamId,
          period,
          spentMicroUsd: 0,
          heldMicroUsd: 0,
          expiresAt: new Date(resetsAt(period).getTime() + KEEP_MS),
        },
      },
      { upsert: true },
    )
  } catch (error) {
    // Another request may insert the same month concurrently.
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error
  }
  const spend = await monidSpend().findOne({ _id })
  const left = budget - (spend?.spentMicroUsd ?? 0) - (spend?.heldMicroUsd ?? 0)

  if (left <= 0) throw exhausted()
  const microUsd = Math.min(Math.floor(wantMicroUsd), left)
  const held = await monidSpend().updateOne(
    {
      _id,
      $expr: { $lte: [{ $add: ['$spentMicroUsd', '$heldMicroUsd', microUsd] }, budget] },
    },
    { $inc: { heldMicroUsd: microUsd } },
  )

  if (held.modifiedCount !== 1) throw exhausted()

  return { teamId, period, microUsd }
}

/** Gives back a hold whose run was never created. */
export async function releaseMonidHold({ teamId, period, microUsd }: MonidHold): Promise<void> {
  await monidSpend().updateOne(
    { _id: spendId(teamId, period), heldMicroUsd: { $gte: microUsd } },
    { $inc: { heldMicroUsd: -microUsd } },
  )
}

/**
 * Records the run a hold was sent for, so its cost settles against that hold
 * whenever it is reported. A run already recorded keeps its first hold.
 */
export async function trackMonidRun(runId: string, hold: MonidHold, now = new Date()) {
  try {
    await monidRuns().insertOne({
      _id: runId,
      teamId: hold.teamId,
      period: hold.period,
      heldMicroUsd: hold.microUsd,
      createdAt: now,
      expiresAt: new Date(now.getTime() + KEEP_MS),
    })
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) {
      await releaseMonidHold(hold)

      return
    }
    // The run exists but nothing can settle it now, so its hold is charged in full.
    logEvent('error', 'monid.run_untracked', {
      runId,
      teamId: hold.teamId,
      message: error instanceof Error ? error.message : String(error),
    })
    await monidSpend().updateOne(
      { _id: spendId(hold.teamId, hold.period), heldMicroUsd: { $gte: hold.microUsd } },
      { $inc: { heldMicroUsd: -hold.microUsd, spentMicroUsd: hold.microUsd } },
    )
  }
}

/**
 * Moves a run's hold to its reported cost, once. A run that is unknown or
 * already settled changes nothing, so every report of the same run is safe.
 */
export async function settleMonidRun(teamId: string, runId: string, costMicroUsd: number) {
  const run = await monidRuns().findOneAndUpdate(
    { _id: runId, teamId, settledAt: { $exists: false } },
    { $set: { settledAt: new Date(), costMicroUsd } },
  )

  if (!run) return false
  await monidSpend().updateOne(
    { _id: spendId(teamId, run.period) },
    { $inc: { heldMicroUsd: -run.heldMicroUsd, spentMicroUsd: costMicroUsd } },
  )

  return true
}

/**
 * Charges a finished run Monid reported for a team. A run this backend holds
 * settles against its hold; one it never recorded, such as a run the proxy
 * stopped waiting for, is charged as it is. Each run is charged once.
 */
export async function chargeMonidRun(
  teamId: string,
  runId: string,
  costMicroUsd: number,
  now = new Date(),
) {
  if (await settleMonidRun(teamId, runId, costMicroUsd)) return
  const period = periodOf(now)
  const expiresAt = new Date(resetsAt(period).getTime() + KEEP_MS)

  try {
    await monidRuns().insertOne({
      _id: runId,
      teamId,
      period,
      heldMicroUsd: 0,
      costMicroUsd,
      settledAt: now,
      createdAt: now,
      expiresAt,
    })
  } catch (error) {
    // Already charged, or another team's run.
    if (error instanceof MongoServerError && error.code === 11000) return
    throw error
  }
  const charge = () =>
    monidSpend().updateOne(
      { _id: spendId(teamId, period) },
      {
        $inc: { spentMicroUsd: costMicroUsd },
        $setOnInsert: { teamId, period, heldMicroUsd: 0, expiresAt },
      },
      { upsert: true },
    )

  try {
    await charge()
  } catch (error) {
    // The month's document was inserted concurrently; it is there now.
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error
    await charge()
  }
}

const UNIT_MICRO_USD: Record<string, number> = {
  MICRO_DOLLAR: 1,
  CENT: 10_000,
  DOLLAR: MICRO_USD,
}
const FINISHED = new Set(['COMPLETED', 'FAILED', 'BLOCKED', 'STOPPED', 'TIMED_OUT'])

type MonidAmount = { currency?: unknown; value?: unknown; unit?: unknown }
type MonidRun = {
  runId?: unknown
  status?: unknown
  billing?: { reportedCost?: MonidAmount }
  cost?: MonidAmount
}

/**
 * A run Monid reports as finished, with the cost it billed in micro-USD; null
 * while it is still going or when its cost is missing.
 */
export function finishedMonidRun(body: unknown): { runId: string; costMicroUsd: number } | null {
  const run = body as MonidRun | null

  if (
    typeof run?.runId !== 'string' ||
    typeof run.status !== 'string' ||
    !FINISHED.has(run.status)
  ) {
    return null
  }
  const costMicroUsd = billedMicroUsd(run)

  return Number.isSafeInteger(costMicroUsd) && costMicroUsd >= 0
    ? { runId: run.runId, costMicroUsd }
    : null
}

// A run's own response and its webhook carry `billing.reportedCost`, an integer
// count of a stated unit; `GET /v1/runs/:id` carries `cost` in USD. -1 when neither.
function billedMicroUsd(run: MonidRun): number {
  const reported = run.billing?.reportedCost

  if (reported) {
    const scale = UNIT_MICRO_USD[String(reported.unit)]

    return reported.currency === 'USD' && Number.isSafeInteger(reported.value) && scale
      ? (reported.value as number) * scale
      : -1
  }
  const { currency, value } = run.cost ?? {}

  return currency === 'USD' && typeof value === 'number' ? Math.round(value * MICRO_USD) : -1
}
