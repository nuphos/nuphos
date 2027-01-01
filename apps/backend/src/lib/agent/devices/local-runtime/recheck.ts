import { logError } from '@/lib/observability'

import { agentDevices, listAgentDevicesForUser } from '../store'

import { tunnelBus } from './bus'
import { holderChannel } from './protocol'

import type { HolderMessage } from './protocol'

/**
 * Asks every tunnel of this user's computers to check its sign-in again, so one
 * opened with a session or token that just ended closes now. Never throws.
 */
export async function recheckTunnels(userId: string): Promise<void> {
  try {
    const devices = await listAgentDevicesForUser(userId)
    const message = JSON.stringify({ t: 'recheck' } satisfies HolderMessage)

    await Promise.all(
      devices.map((d) => tunnelBus().publish(holderChannel(userId, d.deviceId), message)),
    )
  } catch {
    // Each tunnel also checks on its own every few minutes.
  }
}

/**
 * Closes what `UNSEALED` names, open for `teamId` on any computer it may use: its members' own, its
 * Boxes, and those shared with it. Never throws: the team encrypts by now, whatever is missed here.
 */
export async function closeUnsealed(teamId: string, memberIds: string[]): Promise<void> {
  const failed = (error: unknown) => {
    logError('agent.local_runtime.close_unsealed_failed', error, { team_id: teamId }, 'warn')
  }

  try {
    const devices = await agentDevices()
      .find({
        $or: [
          { userId: { $in: memberIds } },
          { 'box.teamId': teamId },
          { 'access.teamId': teamId },
        ],
      })
      .toArray()
    const message = JSON.stringify({ t: 'revoke-actor', teamId } satisfies HolderMessage)

    await Promise.all(
      devices.map((d) =>
        tunnelBus().publish(holderChannel(d.userId, d.deviceId), message).catch(failed),
      ),
    )
  } catch (error) {
    failed(error)
  }
}
