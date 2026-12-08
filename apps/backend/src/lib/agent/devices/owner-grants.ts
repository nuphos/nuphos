import { auditEach } from './device-grants'
import { agentDevices } from './store'

import type { DeviceAccessChanger } from './access-audit'

/**
 * An owner who left the team: their own computers stop being shared in it. The grant stays,
 * emptied, so the team's administrators still see the computer and can remove it; nobody else
 * reaches it, and an owner who rejoins finds it private.
 */
export async function dropOwnerTeamGrants(
  teamId: string,
  ownerId: string,
  by: DeviceAccessChanger,
): Promise<void> {
  await auditEach(
    teamId,
    by,
    {
      userId: ownerId,
      box: { $exists: false },
      access: {
        $elemMatch: {
          teamId,
          $or: [{ everyone: true }, { userIds: { $ne: [] } }, { managerIds: { $ne: [] } }],
        },
      },
    },
    {
      $set: {
        'access.$[grant].everyone': false,
        'access.$[grant].userIds': [],
        'access.$[grant].managerIds': [],
      },
    },
    () => ({ everyone: false, userIds: [], managerIds: [] }),
    [{ 'grant.teamId': teamId }],
  )
}

/** A person's computer stops being granted in this team; the computer and other teams' grants stay. */
export async function removeTeamGrant(
  teamId: string,
  ownerId: string,
  deviceId: string,
  by: DeviceAccessChanger,
): Promise<boolean> {
  const filter = { userId: ownerId, deviceId, box: { $exists: false }, 'access.teamId': teamId }
  const found = await agentDevices().findOne(filter)

  if (!found) return false
  await auditEach(teamId, by, filter, { $pull: { access: { teamId } } }, () => null)

  return true
}
