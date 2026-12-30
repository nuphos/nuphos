// A team's vCPU limit, applied where a Box starts: the vCPUs of its running Boxes,
// as instabox reports them, must stay within it. The limit is the team document's
// `boxVcpuLimit`, written by a separate billing service, else the deployment default.
// A team on the default may also have a free allowance (box-free).

import { randomUUID } from 'node:crypto'

import { Sandbox } from '@insforge/instabox-sdk'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'

import { assertFreeAllowance } from './box-free'
import { accountSizes, boxConnection } from './box-instabox-account'
import { CREATE_TIMEOUT_MS, QUICK_TIMEOUT_MS, connection, unavailable } from './box-instabox-client'
import { assertWithinLimit, isRunning, runningVcpus } from './box-vcpu'
import { teamOrderingVcpus } from './store'

import type { BoxAccountRef, BoxSize } from './box-instabox-account'

export type { BoxSize } from './box-instabox-account'

/**
 * The team's limit, whether its own document sets it, and where that plan is billed:
 * `stripe` (on the web) or `apple` (the App Store), as the billing service records it.
 * Plans from before it recorded the source are all Stripe's. Undefined limit is unlimited.
 */
export async function teamVcpuLimit(teamId: string) {
  const team = await teams().findOne(
    { _id: new ObjectId(teamId) },
    { projection: { boxVcpuLimit: 1, planSource: 1 } },
  )
  const own = team?.boxVcpuLimit

  return {
    limit: own ?? config.box.defaultVcpuLimit,
    own: own !== undefined,
    source: own === undefined ? null : (team?.planSource ?? 'stripe'),
  }
}

/** The team's machines with their states and sizes, as instabox knows them. */
async function teamMachines(teamId: string) {
  try {
    const machines = await Sandbox.list({ ...connection(QUICK_TIMEOUT_MS), metadata: { teamId } })

    return machines.map(({ sandboxId, state, machine }) => ({
      sandboxId,
      state,
      vcpus: machine.spec.vcpus,
    }))
  } catch (error) {
    throw unavailable("Could not read the team's computers", error)
  }
}

/** The sizes the Box's account offers, the deployment's when unset, smallest first. */
export async function boxSizes(box?: BoxAccountRef): Promise<BoxSize[]> {
  try {
    return await accountSizes(
      box ? await boxConnection(box, QUICK_TIMEOUT_MS) : connection(QUICK_TIMEOUT_MS),
    )
  } catch (error) {
    if (error instanceof AppError) throw error
    throw unavailable('Could not read the computer sizes', error)
  }
}

/** The size of `vcpus`, the smallest when unset; one the account does not offer is refused. */
export async function boxSize(vcpus?: number, box?: BoxAccountRef): Promise<BoxSize> {
  const sizes = await boxSizes(box)
  const size = vcpus === undefined ? sizes[0] : sizes.find((s) => s.vcpus === vcpus)

  if (!size)
    throw new AppError(
      400,
      'box_size',
      `A computer from Nuphos comes with ${sizes.map((s) => String(s.vcpus)).join(' or ')} vCPU`,
    )

  return size
}

/**
 * How long a Box without its machine counts as being ordered. The margin covers the requests
 * and retries made before the SDK starts its own wait of CREATE_TIMEOUT_MS.
 */
export const ORDERING_MS = CREATE_TIMEOUT_MS + 5 * 60_000

/** vCPUs the team's running Boxes use, Boxes still being ordered included. */
export async function teamBoxUsage(teamId: string) {
  const orderedSince = new Date(Date.now() - ORDERING_MS)
  const [machines, ordering] = await Promise.all([
    teamMachines(teamId),
    teamOrderingVcpus(teamId, orderedSince),
  ])

  return { machines, usedVcpus: runningVcpus(machines) + ordering }
}

async function checkWithinLimit(
  teamId: string,
  { limit, own }: { limit: number; own: boolean },
  starting: { vcpus: number } | { sandboxId: string },
) {
  const { machines, usedVcpus } = await teamBoxUsage(teamId)
  // A machine already running, or gone, starts nothing new.
  const vcpus =
    'vcpus' in starting
      ? starting.vcpus
      : machines.find((m) => m.sandboxId === starting.sandboxId && !isRunning(m.state))?.vcpus

  if (vcpus === undefined) return
  if (!own)
    await assertFreeAllowance(
      teamId,
      machines.filter((m) => m.state !== 'deleted').length,
      'vcpus' in starting,
    )
  assertWithinLimit(teamId, limit, usedVcpus, vcpus)
}

/** Refuses, with the 402 a start would give, resuming a Box the team's limit does not allow now. */
export async function assertCanResume(teamId: string, sandboxId: string): Promise<void> {
  const { limit, own } = await teamVcpuLimit(teamId)

  if (limit !== undefined) await checkWithinLimit(teamId, { limit, own }, { sandboxId })
}

/** How long a start may hold the team's start lease if it never releases it. */
const LEASE_MS = 60_000
/** How long a start waits for another start in the same team. */
const LEASE_WAIT_MS = 10_000

async function acquireStartLease(teamId: string): Promise<string | null> {
  const token = randomUUID()
  const deadline = Date.now() + LEASE_WAIT_MS

  do {
    const now = new Date()
    const result = await teams().updateOne(
      { _id: new ObjectId(teamId), $nor: [{ 'boxStartLease.until': { $gt: now } }] },
      { $set: { boxStartLease: { token, until: new Date(now.getTime() + LEASE_MS) } } },
    )

    if (result.matchedCount > 0) return token
    await new Promise((resolve) => setTimeout(resolve, 500))
  } while (Date.now() < deadline)

  return null
}

/**
 * Runs `fn` holding the team's start lease, which every start of a Box with a limit takes: a
 * start cannot run alongside it.
 */
export async function withStartLease<T>(teamId: string, fn: () => Promise<T>): Promise<T> {
  const token = await acquireStartLease(teamId)

  if (!token)
    throw new AppError(
      409,
      'box_starting',
      'Another computer in this team is starting. Try again in a moment.',
    )
  try {
    return await fn()
  } finally {
    // Only our own lease: one that expired may already be someone else's.
    await teams().updateOne(
      { _id: new ObjectId(teamId), 'boxStartLease.token': token },
      { $unset: { boxStartLease: '' } },
    )
  }
}

/**
 * Starts a Box, a new one of `vcpus` or the existing `sandboxId`, only within the team's
 * limit. One start per team at a time: the check and the start are not atomic, so two
 * starts must not race.
 */
export async function startWithinLimit<T>(
  teamId: string,
  starting: { vcpus: number } | { sandboxId: string },
  start: () => Promise<T>,
): Promise<T> {
  const { limit, own } = await teamVcpuLimit(teamId)

  if (limit === undefined) return start()

  return withStartLease(teamId, async () => {
    await checkWithinLimit(teamId, { limit, own }, starting)

    return start()
  })
}

/** What the Boxes section shows: use against the limit, the sizes to choose from, and where to upgrade. */
export async function boxUsageView(teamId: string) {
  const { limit, own, source } = await teamVcpuLimit(teamId)
  // An instabox outage leaves usage and sizes unknown rather than failing the read.
  const [usage, sizes] = config.box.instabox
    ? await Promise.all([
        limit !== undefined ? teamBoxUsage(teamId).catch(() => null) : null,
        boxSizes().catch(() => []),
      ])
    : [null, []]

  return {
    /** Null when unlimited. */
    limitVcpus: limit ?? null,
    /** Whether the limit comes from the team's own subscription. */
    subscribed: own,
    /** Where that subscription is billed, `stripe` or `apple`; null without one. */
    planSource: source,
    usedVcpus: usage?.usedVcpus ?? null,
    /** A new Box's default size: the smallest. Kept for Desktops that predate `sizes`. */
    boxVcpus: sizes[0]?.vcpus ?? null,
    /** The sizes a new Box can have, smallest first. */
    sizes,
    /** Every Box of the team with its own size; `running` ones count against the limit. */
    boxes: (usage?.machines ?? [])
      .filter((machine) => machine.state !== 'deleted')
      .map(({ sandboxId, state, vcpus }) => ({ sandboxId, vcpus, running: isRunning(state) })),
    billingUrl: config.box.billingUrl ?? null,
  }
}
