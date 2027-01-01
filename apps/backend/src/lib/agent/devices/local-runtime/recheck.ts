import { listAgentDevicesForUser } from '../store'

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

/** Closes the files, screens and terminals open on the computers of `teamId`'s members for it. */
export async function closeUnsealed(teamId: string, memberIds: string[]): Promise<void> {
  const devices = (await Promise.all(memberIds.map(listAgentDevicesForUser))).flat()
  const message = JSON.stringify({ t: 'revoke-actor', teamId } satisfies HolderMessage)

  await Promise.all(
    devices.map((d) => tunnelBus().publish(holderChannel(d.userId, d.deviceId), message)),
  )
}
