import { logEvent } from '@/lib/observability'

import { buildDeviceAccessAuditEntry, teamGrant } from './access-audit'
import { recordAccessChange } from './agent-sign-ins'
import { migrateDeviceAccessGrants } from './device-grants-migration'
import { agentDevices } from './store'

import type { DeviceAccessAuditEntry, DeviceAccessChanger } from './access-audit'
import type { AgentDevice, DeviceGrant } from './store'
import type { Document, Filter, UpdateFilter } from 'mongodb'

// Kept with the audit, so box-access needs nothing from here: ending sign-ins resets through it.
export { teamGrant }

/**
 * Who besides a computer's owner may use it, one grant per team. A cloud computer counts only in
 * its own team; a person's computer in every team its owner grants in. `managerIds` named those a
 * release before #7535 let manage it. They use it like everyone named; the list is kept only so
 * released apps go on showing each person what they showed before (see device-view).
 */

/** Indexes grants, then moves access stored the old way into them, before any request reads it. */
export async function setupDeviceGrantIndexes(): Promise<void> {
  // Created first, so the collection exists for the drops below on a fresh database.
  await agentDevices().createIndex({ 'access.teamId': 1 }, { name: 'agent_device_access_team' })
  // A filter on 'access.teamId' never implies the old partial filter on 'access.0', so the
  // planner never used that index and every grant lookup scanned the collection.
  await dropIndexIfPresent('agent_device_access')
  // Left by the per-team shares that grants replaced; nothing writes or reads 'shares' now.
  await dropIndexIfPresent('agent_device_shares')
  const migrated = await migrateDeviceAccessGrants()

  if (migrated > 0)
    logEvent('info', 'backend.migration.device_access_grants', { devices: migrated })
}

async function dropIndexIfPresent(name: string): Promise<void> {
  try {
    await agentDevices().dropIndex(name)
  } catch (err) {
    if ((err as { codeName?: string }).codeName !== 'IndexNotFound') throw err
  }
}

/** Who may use the computer in this team besides its owner, counting those it once let manage it. */
export function teamUse(
  device: AgentDevice,
  teamId: string,
): { everyone: boolean; userIds: string[] } {
  const grant = teamGrant(device, teamId)

  return {
    everyone: grant?.everyone ?? false,
    userIds: [...new Set([...(grant?.userIds ?? []), ...(grant?.managerIds ?? [])])],
  }
}

/**
 * Replaces who may use the computer in this team. One update, so two saves at once never leave
 * the team with two grants or none. Every change is audited with who made it and the grant it
 * replaced.
 */
export async function setTeamUse(
  userId: string,
  deviceId: string,
  teamId: string,
  use: { everyone: boolean; userIds: string[] },
  by: DeviceAccessChanger,
  /** Those a released app shows as managing it; left out, those still named are kept. */
  managerIds?: string[],
): Promise<boolean> {
  const others = {
    $filter: { input: { $ifNull: ['$access', []] }, cond: { $ne: ['$$this.teamId', teamId] } },
  }
  const current = {
    $arrayElemAt: [
      {
        $filter: { input: { $ifNull: ['$access', []] }, cond: { $eq: ['$$this.teamId', teamId] } },
      },
      0,
    ],
  }
  const named = (id: string) => use.everyone || use.userIds.includes(id)
  const kept = {
    $let: {
      vars: { current },
      in: {
        $filter: {
          input: { $ifNull: ['$$current.managerIds', []] },
          as: 'id',
          cond: use.everyone ? true : { $in: ['$$id', { $literal: use.userIds }] },
        },
      },
    },
  }
  const before = await agentDevices().findOneAndUpdate(
    { userId, deviceId },
    [
      {
        $set: {
          access: {
            $concatArrays: [
              others,
              [
                {
                  teamId: { $literal: teamId },
                  everyone: { $literal: use.everyone },
                  userIds: { $literal: use.userIds },
                  managerIds: managerIds ? { $literal: managerIds.filter(named) } : kept,
                },
              ],
            ],
          },
          ...legacyUse(teamId, use),
          updatedAt: '$$NOW',
        },
      },
    ],
    { returnDocument: 'before' },
  )

  if (!before) return false
  const managers = (managerIds ?? teamGrant(before, teamId)?.managerIds ?? []).filter(named)

  await recordAccessChange(
    before,
    buildDeviceAccessAuditEntry(before, teamId, { ...use, managerIds: managers }, by),
  )

  return true
}

/**
 * The same list in the fields an older release reads, so a rollback still sees it:
 * a cloud computer's own list, which named its creator, or a person's computer's share.
 */
function legacyUse(teamId: string, use: { everyone: boolean; userIds: string[] }) {
  const isBox = { $eq: [{ $type: '$box' }, 'object'] }
  const owner = { $ifNull: ['$box.createdBy', '$userId'] }
  const otherShares = {
    $filter: { input: { $ifNull: ['$shares', []] }, cond: { $ne: ['$$this.teamId', teamId] } },
  }
  const share = { teamId, level: 'full', ...use }

  return {
    box: {
      $cond: [
        isBox,
        {
          $mergeObjects: [
            '$box',
            {
              access: {
                everyone: { $literal: use.everyone },
                userIds: { $concatArrays: [[owner], { $literal: use.userIds }] },
              },
            },
          ],
        },
        '$$REMOVE',
      ],
    },
    shares: {
      $cond: [
        isBox,
        '$shares',
        {
          $concatArrays: [
            otherShares,
            use.everyone || use.userIds.length > 0 ? [{ $literal: share }] : [],
          ],
        },
      ],
    },
  }
}

/** Lets these people use the computer in this team too, keeping everyone it already lets. */
export async function addTeamUse(
  device: AgentDevice,
  teamId: string,
  userIds: string[],
  by: DeviceAccessChanger,
) {
  const use = teamUse(device, teamId)

  if (use.everyone) return true

  return setTeamUse(
    device.userId,
    device.deviceId,
    teamId,
    {
      everyone: false,
      userIds: [...new Set([...use.userIds, ...userIds])],
    },
    by,
  )
}

/** Someone who left the team keeps no use of any computer in it. */
export async function dropFromTeamGrants(
  teamId: string,
  userId: string,
  by: DeviceAccessChanger,
): Promise<void> {
  const without = (ids: string[]) => ids.filter((id) => id !== userId)

  await auditEach(
    teamId,
    by,
    { access: { $elemMatch: { teamId, $or: [{ userIds: userId }, { managerIds: userId }] } } },
    { $pull: { 'access.$[grant].userIds': userId, 'access.$[grant].managerIds': userId } },
    (grant) => ({
      everyone: grant.everyone,
      userIds: without(grant.userIds),
      managerIds: without(grant.managerIds),
    }),
    [{ 'grant.teamId': teamId }],
  )
}

/**
 * Updates every computer the filter matches, one at a time so each audit names the grant it
 * replaced. The update must stop the computer matching; one that comes back anyway ends the loop.
 */
export async function auditEach(
  teamId: string,
  by: DeviceAccessChanger,
  filter: Filter<AgentDevice>,
  update: UpdateFilter<AgentDevice>,
  next: (grant: DeviceGrant) => Omit<DeviceGrant, 'teamId'> | null,
  arrayFilters?: Document[],
  owner?: DeviceAccessAuditEntry['owner'],
): Promise<void> {
  const seen = new Set<string>()

  for (;;) {
    const before = await agentDevices().findOneAndUpdate(filter, update, {
      returnDocument: 'before',
      ...(arrayFilters ? { arrayFilters } : {}),
    })

    if (!before) return
    if (seen.has(String(before._id))) {
      logEvent('warn', 'agent.device_grants.audit_loop_repeat', { deviceId: before.deviceId })

      return
    }
    seen.add(String(before._id))
    const grant = teamGrant(before, teamId)

    await recordAccessChange(before, {
      ...buildDeviceAccessAuditEntry(before, teamId, grant ? next(grant) : null, by),
      ...(owner ? { owner } : {}),
    })
  }
}

/**
 * The team's cloud computers someone owned pass to the team's owner when they leave, each
 * audited with who held it before. Who may use it does not change.
 */
export async function transferTeamComputers(
  teamId: string,
  fromId: string,
  toId: string,
  by: DeviceAccessChanger,
): Promise<void> {
  await auditEach(
    teamId,
    by,
    { 'box.teamId': teamId, 'box.createdBy': fromId, 'box.provider': { $ne: 'k8s' } },
    { $set: { 'box.createdBy': toId, updatedAt: new Date() } },
    ({ everyone, userIds, managerIds }) => ({ everyone, userIds, managerIds }),
    undefined,
    { from: fromId, to: toId },
  )
}
