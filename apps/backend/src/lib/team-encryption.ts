// Turning on an end-to-end encrypted team (nuphos/nuphos#7147).
import { ObjectId } from 'mongodb'

import { AppError } from '@/lib/errors'
import { capabilities } from '@/lib/identity/encryption'
import { mapTeam, teams } from '@/lib/identity/shared'
import { exclusive } from '@/lib/vault'
import { lockOf } from '@/lib/vault-team'
import { backupStatus } from '@/lib/vault-team-recovery'

import type { TeamCapabilities } from '@/lib/identity/encryption'
import type { NuphosTeam } from '@/lib/identity/types'

/**
 * Turns end-to-end encryption on, once losing every device would still leave a way back in.
 * Under the team key's lock, so no device removal slips between the check and the switch.
 */
export function enableTeamEncryption(teamId: string): Promise<NuphosTeam> {
  return exclusive(lockOf(teamId), async () => {
    if (!(await backupStatus(teamId)).satisfied)
      throw new AppError(
        409,
        'vault_team_backup_required',
        'Verify a recovery code or approve a second personal device first',
      )
    const live = { _id: new ObjectId(teamId), deletedAt: { $exists: false } }

    await teams().updateOne(
      { ...live, 'encryption.state': { $nin: ['enabling', 'on'] } },
      { $set: { encryption: { state: 'enabling', since: new Date() }, updatedAt: new Date() } },
    )
    const team = await teams().findOne(live)

    if (!team) throw new AppError(404, 'team_not_found', 'Team not found')

    return mapTeam(team)
  })
}

/** What the server may still do with this team's data; no team, or one it cannot find, keeps it all. */
export async function teamCapabilities(teamId?: string | null): Promise<TeamCapabilities> {
  if (!teamId || !ObjectId.isValid(teamId)) return capabilities()
  const team = await teams().findOne(
    { _id: new ObjectId(teamId) },
    { projection: { encryption: 1 } },
  )

  return capabilities(team?.encryption?.state)
}
