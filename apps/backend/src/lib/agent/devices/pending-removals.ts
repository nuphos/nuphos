import { logEvent } from '@/lib/observability'

import { forgetAgentRemoval, removeDeviceAgent } from './agent-registry-store'
import { deviceOwner } from './box-access'
import { removeLocalAgentInstance } from './local-runtime/instances'
import { runtimePresenceStore } from './local-runtime/presence'
import { agentDevices, isActiveTeamMember } from './store'

import type { PendingRemoval } from './agent-registry'
import type { LocalRuntimePresence } from './local-runtime/presence'
import type { LocalRuntimeStatus } from './local-runtime/protocol'

/** A computer's pending removals and its current owner, who is not always its transport user. */
type PendingOnDevice = { removals: PendingRemoval[]; owner: string; box?: boolean }

export type PendingRemovalDeps = {
  pending: (userId: string, deviceId: string) => Promise<PendingOnDevice | undefined>
  remove: typeof removeLocalAgentInstance
  forgetAgent: typeof removeDeviceAgent
  forget: typeof forgetAgentRemoval
  isMember: typeof isActiveTeamMember
  /** Runs a retry later; a removal that failed is tried again without waiting for a report. */
  later: (retry: () => void, ms: number) => void
}

const defaultDeps: PendingRemovalDeps = {
  pending: async (userId, deviceId) => {
    const device = await agentDevices().findOne(
      { userId, deviceId },
      { projection: { userId: 1, box: 1, removedAgents: 1 } },
    )

    return device
      ? {
          removals: device.removedAgents ?? [],
          owner: deviceOwner(device),
          box: Boolean(device.box),
        }
      : undefined
  },
  remove: removeLocalAgentInstance,
  forgetAgent: removeDeviceAgent,
  forget: forgetAgentRemoval,
  isMember: isActiveTeamMember,
  later: (retry, ms) => {
    setTimeout(retry, ms).unref()
  },
}

const RETRY_MS = 60_000
const RETRIES = 5
/** Devices whose pending removals are being settled here, so two reports never race one. */
const settling = new Set<string>()
/** Devices asked to settle again while a pass was running: a removal saved meanwhile. */
const again = new Set<string>()

/**
 * Who the computer runs a pending removal or reset for: whoever asked while they are still
 * in the team, else the computer's owner. Undefined when no one in that team can any longer.
 */
export async function pendingActor(
  pending: Pick<PendingRemoval, 'actorId' | 'teamId'>,
  owner: string,
  deps: Pick<PendingRemovalDeps, 'isMember'>,
): Promise<string | undefined> {
  if (await deps.isMember(pending.actorId, pending.teamId)) return pending.actorId
  if (await deps.isMember(owner, pending.teamId)) return owner

  return undefined
}

/**
 * Has a computer that just reported in delete the agents removed while it was offline. A
 * removal it cannot carry out stays pending (and hidden), retried a few times while the
 * computer stays connected and again on its next report. Never throws.
 */
export async function settlePendingRemovals(
  userId: string,
  deviceId: string,
  status: LocalRuntimeStatus,
  deps: PendingRemovalDeps = defaultDeps,
  attempt = 0,
): Promise<void> {
  const key = `${userId}:${deviceId}`

  if (status.agentInstances !== true) return
  if (settling.has(key)) {
    again.add(key)

    return
  }
  settling.add(key)
  let failed = false

  try {
    const { removals, owner, box } = (await deps.pending(userId, deviceId)) ?? {
      removals: [],
      owner: userId,
    }

    for (const removal of removals) {
      // A person's computer from before it could remove its own agent keeps it hidden till then.
      if ('provider' in removal.agent && !box && !status.agentInventory) continue
      try {
        // A Box passed to a new owner keeps its transport user, so the owner is read from it.
        const actorId = await pendingActor(removal, owner, deps)

        if (!actorId) {
          // No one left may delete it, so it stops hiding the agent instead of hiding it forever.
          await deps.forget(userId, deviceId, removal.id)
          logFailure(deviceId, 'no one in the team may remove it any longer', removal.id)
          continue
        }
        await deps.remove({ userId, actorId, deviceId, teamId: removal.teamId }, removal.agent)
        // Drops an entry a report registered before the removal was marked.
        await deps.forgetAgent(userId, deviceId, removal.agent)
        await deps.forget(userId, deviceId, removal.id)
      } catch (error) {
        failed = true
        logFailure(deviceId, error, removal.id)
      }
    }
  } catch (error) {
    failed = true
    logFailure(deviceId, error)
  } finally {
    settling.delete(key)
  }
  if (again.delete(key)) return settlePendingRemovals(userId, deviceId, status, deps, attempt)
  if (failed && attempt < RETRIES)
    deps.later(
      () => void settlePendingRemovals(userId, deviceId, status, deps, attempt + 1),
      RETRY_MS,
    )
}

function logFailure(deviceId: string, error: unknown, removalId?: string): void {
  logEvent('warn', 'agent.device.pending_removal_failed', {
    device_id: deviceId,
    ...(removalId ? { removal_id: removalId } : {}),
    error_message: error instanceof Error ? error.message : String(error),
  })
}

/**
 * Settles on the latest report of a computer connected right now: one that reconnected while the
 * work was being saved has already reported in, and would not report again. A presence that
 * cannot be read says nothing about the computer, so it is read again. `read` must throw then.
 */
export async function settleIfReported(
  read: () => Promise<LocalRuntimePresence | null>,
  settle: (status: LocalRuntimeStatus) => unknown,
  later: PendingRemovalDeps['later'],
  attempt = 0,
): Promise<void> {
  const presence = await read().catch(() => undefined)

  if (presence?.status) await settle(presence.status)
  else if (presence === undefined && attempt < RETRIES)
    later(() => void settleIfReported(read, settle, later, attempt + 1), RETRY_MS)
}

export function settleIfConnected(
  userId: string,
  deviceId: string,
  deps: PendingRemovalDeps = defaultDeps,
): Promise<void> {
  return settleIfReported(
    () => runtimePresenceStore().get(userId, deviceId, { orThrow: true }),
    (status) => settlePendingRemovals(userId, deviceId, status, deps),
    deps.later,
  )
}
