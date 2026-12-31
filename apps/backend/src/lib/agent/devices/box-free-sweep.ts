// Pauses free Boxes (box-free): one nobody used for IDLE_PAUSE_MS, and every running one of a
// team whose month's hours are used. A Box is used while data moves on its tunnel's streams
// (agent turns, commands, terminals, desktops), as the replica holding the tunnel records on
// its presence, or while one of its agents is mid-turn: a tool can run long without output.
// One replica sweeps each minute: two pausing the same Box raced, and usage was noted twice.
// Once an hour, where the deployment sets COMPUTER_FREE_DELETE_AFTER_DAYS, it also deletes free Boxes
// nobody started for that many days (#6122); a returning user gets a new one (box-first-team).

import { Sandbox } from '@insforge/instabox-sdk'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { agentBusy, hostAgents } from '@/lib/claude-code-preview/computer-update'
import { teams } from '@/lib/identity/shared'
import { logError, logEvent } from '@/lib/observability'
import { claimRun } from '@/lib/redis'
import { retireComputerVaultKeys } from '@/lib/vault-last-key'

import { deleteBox } from './box-delete'
import { IDLE_PAUSE_MS, freeAllowance, monthVcpuHours, teamVcpuHours } from './box-free'
import { killBox, pauseBox } from './box-instabox'
import { QUICK_TIMEOUT_MS, connection } from './box-instabox-client'
import { withStartLease } from './box-instabox-limit'
import { noteBoxUsage, teamsLastReadRunning } from './box-usage-history'
import { isRunning } from './box-vcpu'
import { runtimePresenceStore } from './local-runtime/presence'
import { agentDevices } from './store'

import type { LocalRuntimePresence } from './local-runtime/presence'
import type { LocalRuntimeStatus } from './local-runtime/protocol'

const SWEEP_MS = 60_000
const DELETE_SWEEP_MS = 3_600_000
/** How long the sweep keeps starting deletions under a team's start lease, which lasts 60s. */
const LEASE_USE_MS = 30_000
/** At most this many deletions an hour, so a backlog goes in small batches, oldest first. */
const DELETES_PER_SWEEP = 10
const DAY_MS = 86_400_000

export type RunningBox = { teamId: string; userId: string; deviceId: string }

export type FreeSweepDeps = {
  /** The deployment account's running Boxes; a team's own account has no allowance. */
  running: () => Promise<RunningBox[]>
  lastReadRunning: typeof teamsLastReadRunning
  /** Of these teams, the ones whose plan sets their own limit. */
  subscribed: (teamIds: string[]) => Promise<Set<string>>
  monthVcpuHours: typeof monthVcpuHours
  presence: (userId: string, deviceId: string) => Promise<LocalRuntimePresence | null>
  /** Whether one of the Box's agents is mid-turn. */
  busy: (teamId: string, box: RunningBox, status: LocalRuntimeStatus) => Promise<boolean>
  pause: (userId: string, deviceId: string) => Promise<unknown>
  noteUsage: (teamId: string) => void
}

/** The deployment account's running Boxes. */
export async function runningBoxes(): Promise<RunningBox[]> {
  return (await Sandbox.list(connection(QUICK_TIMEOUT_MS))).flatMap(({ state, metadata }) =>
    isRunning(state) && metadata.teamId && metadata.deviceId && metadata.createdBy
      ? [{ teamId: metadata.teamId, userId: metadata.createdBy, deviceId: metadata.deviceId }]
      : [],
  )
}

export async function hostBusy(teamId: string, box: RunningBox, status: LocalRuntimeStatus) {
  for (const id of hostAgents(box, status)) if (await agentBusy(teamId, id, box.userId)) return true

  return false
}

async function subscribedTeams(teamIds: string[]): Promise<Set<string>> {
  const found = await teams()
    .find(
      {
        _id: { $in: teamIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id)) },
        boxVcpuLimit: { $exists: true },
      },
      { projection: { _id: 1 } },
    )
    .toArray()

  return new Set(found.map((team) => team._id.toHexString()))
}

const defaultDeps: FreeSweepDeps = {
  running: runningBoxes,
  lastReadRunning: teamsLastReadRunning,
  subscribed: subscribedTeams,
  monthVcpuHours,
  presence: (userId, deviceId) => runtimePresenceStore().get(userId, deviceId),
  busy: hostBusy,
  pause: pauseBox,
  noteUsage: noteBoxUsage,
}

export async function sweepFreeBoxes(nowMs = Date.now(), deps = defaultDeps): Promise<void> {
  const allowance = freeAllowance()

  if (!allowance || !config.box.instabox) return
  if (!(await claimRun('agent:free-box-sweep', SWEEP_MS - 5_000))) return
  // Teams with no running Box left are read too: a pause whose reading was missed would
  // otherwise count as running until that sample expires. Running Boxes replace the empty list.
  const byTeam = new Map<string, RunningBox[]>([
    ...(await deps.lastReadRunning()).map((id): [string, RunningBox[]] => [id, []]),
    ...Map.groupBy(await deps.running(), (box) => box.teamId),
  ])
  const subscribed = await deps.subscribed([...byTeam.keys()])

  for (const [teamId, boxes] of byTeam) {
    if (subscribed.has(teamId)) continue
    // A fresh reading each sweep, so a missed pause or resume does not skew the hours.
    deps.noteUsage(teamId)
    const spent = (await deps.monthVcpuHours(teamId, nowMs)) >= allowance.vcpuHours

    for (const box of boxes) {
      const { userId, deviceId } = box
      // One read for both: a second one that failed would leave no agents to ask.
      const { status, usedAt } = (spent ? null : await deps.presence(userId, deviceId)) ?? {}

      // A Box whose host has not connected has no use recorded; the hours still bound it.
      if (!spent && (usedAt === undefined || nowMs - usedAt < IDLE_PAUSE_MS)) continue
      if (status && (await deps.busy(teamId, box, status))) continue
      try {
        await deps.pause(userId, deviceId)
        logEvent('info', 'agent.box.free_paused', {
          team_id: teamId,
          device_id: deviceId,
          reason: spent ? 'hours' : 'idle',
        })
      } catch (error) {
        logError('agent.box.free_pause_failed', error, { team_id: teamId, device_id: deviceId })
      }
    }
  }
}

export type FreeBox = { teamId: string; userId: string; deviceId: string }

export type FreeDeleteDeps = {
  /** Boxes on the deployment's account created before `before`; the plan is checked after. */
  created: (before: Date) => Promise<FreeBox[]>
  subscribed: FreeSweepDeps['subscribed']
  running: FreeSweepDeps['running']
  /** Whether one of the team's Boxes is running, read now. */
  teamRunning: (teamId: string) => Promise<boolean>
  ranVcpuHours: typeof teamVcpuHours
  /** Runs `fn` holding the team's start lease, which a resume takes too. */
  lease: <T>(teamId: string, fn: () => Promise<T>) => Promise<T>
  /** Kills the Box's machine; throws when instabox refuses, so the row stays for the next run. */
  kill: (userId: string, deviceId: string) => Promise<void>
  /**
   * Runs `kill`, then drops the Box's Vault keys; false, running neither, when it holds the
   * only key to an item.
   */
  retireVaultKeys: (userId: string, deviceId: string, kill: () => Promise<void>) => Promise<boolean>
  delete: (userId: string, deviceId: string) => Promise<unknown>
  /** Keeps that the Box was deleted, so the team's Tasks on it can say why it is gone. */
  record: (teamId: string, deviceId: string, at: Date) => Promise<unknown>
}

const defaultDeleteDeps: FreeDeleteDeps = {
  created: async (before) =>
    (
      await agentDevices()
        .find(
          {
            'box.provider': 'instabox',
            'box.accountId': { $exists: false },
            createdAt: { $lt: before },
          },
          { projection: { userId: 1, deviceId: 1, box: 1 }, sort: { createdAt: 1 } },
        )
        .toArray()
    ).flatMap(({ userId, deviceId, box }) =>
      box ? [{ teamId: box.teamId, userId, deviceId }] : [],
    ),
  subscribed: subscribedTeams,
  running: runningBoxes,
  teamRunning: async (teamId) =>
    (await Sandbox.list({ ...connection(QUICK_TIMEOUT_MS), metadata: { teamId } })).some(
      ({ state }) => isRunning(state),
    ),
  ranVcpuHours: teamVcpuHours,
  // A team with no document cannot resume a Box, and the lease needs one.
  lease: async (teamId, fn) =>
    (await teams().countDocuments({ _id: new ObjectId(teamId) }, { limit: 1 }))
      ? withStartLease(teamId, fn)
      : fn(),
  kill: killBox,
  retireVaultKeys: retireComputerVaultKeys,
  // Its Vault keys are already dropped, so nothing is left to refuse it.
  delete: (userId, deviceId) => deleteBox(userId, deviceId, { force: true }),
  record: (teamId, deviceId, at) =>
    teams().updateOne(
      { _id: new ObjectId(teamId) },
      { $push: { freeBoxesDeleted: { $each: [{ deviceId, at }], $slice: -5 } } },
    ),
}

/**
 * Deletes a free team's Boxes when none of them ran in the last `freeDeleteAfterDays`: the
 * usage samples hold every start and pause, so a Box that ran across the window's start counts
 * as started. Older Boxes only, and none running now, so a Box still starting is never one.
 */
export async function deleteUnstartedFreeBoxes(
  nowMs = Date.now(),
  deps = defaultDeleteDeps,
): Promise<void> {
  const days = config.box.freeDeleteAfterDays

  if (!days || !freeAllowance() || !config.box.instabox) return
  if (!(await claimRun('agent:free-box-delete', DELETE_SWEEP_MS - 60_000))) return
  const from = nowMs - days * DAY_MS
  const byTeam = Map.groupBy(await deps.created(new Date(from)), (box) => box.teamId)
  const [subscribed, running] = await Promise.all([
    deps.subscribed([...byTeam.keys()]),
    deps.running().then((boxes) => new Set(boxes.map((box) => box.deviceId))),
  ])

  let left = DELETES_PER_SWEEP
  const unused = async (teamId: string) =>
    !(await deps.subscribed([teamId])).has(teamId) &&
    !(await deps.teamRunning(teamId)) &&
    (await deps.ranVcpuHours(teamId, from, nowMs)) === 0

  for (const [teamId, boxes] of byTeam) {
    if (subscribed.has(teamId) || boxes.some((box) => running.has(box.deviceId))) continue
    if ((await deps.ranVcpuHours(teamId, from, nowMs)) > 0) continue
    if (left <= 0) return
    try {
      // The reads above are from the start of the run; a resume since then holds or has held
      // this lease, so checked again under it, a Box being started is never deleted.
      await deps.lease(teamId, async () => {
        // The lease lasts a minute; Boxes past this wait for the next run.
        const stopAt = Date.now() + LEASE_USE_MS

        if (!(await unused(teamId))) return
        for (const { userId, deviceId } of boxes) {
          if (Date.now() > stopAt || left <= 0) return
          try {
            // Killed first: a machine left running would still count against the team, and with
            // its row gone nothing would retry, so the team could never get a Box again.
            const kill = async () => {
              left--
              await deps.kill(userId, deviceId)
            }

            // Kept, and asked again next run: deleting it would lose what only it can open. It
            // does not count against the run's deletes, so such Boxes never hold up the rest.
            if (!(await deps.retireVaultKeys(userId, deviceId, kill))) continue
            await deps.delete(userId, deviceId)
            logEvent('info', 'agent.box.free_deleted', {
              team_id: teamId,
              device_id: deviceId,
              days,
            })
            await deps.record(teamId, deviceId, new Date(nowMs))
          } catch (error) {
            logError('agent.box.free_delete_failed', error, {
              team_id: teamId,
              device_id: deviceId,
            })
          }
        }
      })
    } catch (error) {
      logError('agent.box.free_delete_failed', error, { team_id: teamId })
    }
  }
}

export function startFreeBoxSweep(): () => void {
  let running = false
  const sweep = async () => {
    if (running) return
    running = true
    try {
      await sweepFreeBoxes()
      await deleteUnstartedFreeBoxes()
    } catch (error) {
      logError('agent.box.free_sweep_failed', error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void sweep(), SWEEP_MS)

  timer.unref()

  return () => {
    clearInterval(timer)
  }
}
