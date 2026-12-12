// A user's first team starts with its free Box already on the way, so a new account has a
// computer by the time it reaches the app (#4186). It is the Box the user could create by hand:
// the same create path, the smallest size, and the free allowance's one-Box-per-team and hours.
// Its OpenCode comes signed in to OpenRouter on a small key Nuphos gives, where the deployment does.
// A user who comes back with no computer left, as after an unstarted free Box is deleted (#6122),
// gets the same Box again when an app lists their teams (#6123).

import { createBox } from '@/lib/agent/devices/box-instabox-create'
import { getMyTeams } from '@/lib/identity'
import { logError, logEvent } from '@/lib/observability'
import { claimRun } from '@/lib/redis'

import { freeAllowance } from './box-free'
import { boxesAvailable } from './box-instabox-client'
import { teamVcpuLimit } from './box-instabox-limit'
import { listAgentDevicesForUser, listTeamBoxes } from './store'

import type { NuphosTeam } from '@/lib/identity'

const REISSUE_EVERY_MS = 3_600_000

/**
 * Starts the free Box of `teamId` when it is the only team `userId` owns and the deployment
 * gives teams a free Box. Never throws: a Box that cannot start leaves the team as it was.
 */
export async function startFirstTeamBox(userId: string, teamId: string): Promise<void> {
  if (!freeAllowance() || !boxesAvailable()) return
  try {
    const owned = (await getMyTeams(userId)).filter((team) => team.ownerID === userId)

    if (owned.length !== 1) return
    await createBox(userId, teamId, 'Computer 1', { openRouterGift: true })
    logEvent('info', 'agent.box.first_team_started', { user_id: userId, team_id: teamId })
  } catch (error) {
    logError('agent.box.first_team_failed', error, { user_id: userId, team_id: teamId })
  }
}

export type ReissueDeps = {
  ownPlan: (teamId: string) => Promise<boolean>
  computers: (userId: string, teamId: string) => Promise<number>
  create: (...args: Parameters<typeof createBox>) => Promise<unknown>
}

const defaultReissueDeps: ReissueDeps = {
  ownPlan: async (teamId) => (await teamVcpuLimit(teamId)).own,
  computers: async (userId, teamId) =>
    (await listAgentDevicesForUser(userId)).length + (await listTeamBoxes(teamId)).length,
  create: createBox,
}

/**
 * Starts the free Box again for `userId`, whose `teams` an app just listed, when they own exactly
 * one team, it has no plan of its own, and neither they nor the team have any computer. Tried at
 * most once an hour per user; createBox's one-Box-per-team check stops a second Box. Never throws.
 * No OpenRouter key: that gift comes with the first Box only, so deleting a Box cannot earn another.
 */
export async function reissueFreeBox(
  userId: string,
  teams: NuphosTeam[],
  deps = defaultReissueDeps,
): Promise<void> {
  const [owned, ...more] = teams.filter((team) => team.ownerID === userId)

  if (!owned || more.length || !freeAllowance() || !boxesAvailable()) return
  const teamId = owned.id

  try {
    if (!(await claimRun(`agent:free-box-reissue:${userId}`, REISSUE_EVERY_MS))) return
    if ((await deps.ownPlan(teamId)) || (await deps.computers(userId, teamId))) return
    await deps.create(userId, teamId, 'Computer 1')
    logEvent('info', 'agent.box.free_reissued', { user_id: userId, team_id: teamId })
  } catch (error) {
    logError('agent.box.free_reissue_failed', error, { user_id: userId, team_id: teamId })
  }
}
