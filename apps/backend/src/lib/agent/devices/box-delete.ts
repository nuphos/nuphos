import { destroyBox } from '@/lib/agent/devices/box-instabox'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { holderChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { revokeOpenRouterKey } from '@/lib/agent/devices/box-openrouter'
import {
  deleteAgentDevice,
  getAgentDevice,
  listTeamBoxes,
  revokeAgentDeviceCredential,
} from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { retireComputerVaultKeys } from '@/lib/vault-last-key'

import type { AgentDevice } from '@/lib/agent/devices/store'

/**
 * Deletes a Box: kills the machine and drops its Vault keys, closes its tunnel, removes its
 * row, then revokes the OpenRouter key Nuphos gave it. A Box holding the only key to a Vault
 * item is refused first, unless `force`, and a machine still pausing throws before anything
 * is revoked, so the Box stays usable. False when the machine may still run at the provider.
 */
export async function deleteBox(
  userId: string,
  deviceId: string,
  { force = false }: { force?: boolean } = {},
): Promise<boolean> {
  const keyHash = (await getAgentDevice(userId, deviceId))?.box?.openRouterKeyHash
  let killed = false

  // Killed holding its vaults, so no concurrent delete takes the other holder of an item.
  const kill = async () => {
    killed = await destroyBox(userId, deviceId)
  }

  if (!(await retireComputerVaultKeys(userId, deviceId, kill, { force }))) {
    throw new AppError(
      409,
      'vault_last_device',
      'Share or delete the Vault items only this Box can open before deleting it',
    )
  }
  if (await revokeAgentDeviceCredential(userId, deviceId))
    await tunnelBus().publish(holderChannel(userId, deviceId), JSON.stringify({ t: 'revoke' }))
  await deleteAgentDevice(userId, deviceId)
  if (keyHash) await revokeOpenRouterKey(keyHash)

  return killed
}

/**
 * A deleted team's Boxes go with it, so nothing keeps running that no one can reach, even
 * one holding the only key to a Vault item: the team is already gone, so it could not be
 * reached again. One
 * Box that fails is logged and does not stop the rest; a kill the provider refused is
 * already logged by destroyBox as agent.box.kill_failed with the team id.
 */
export async function deleteTeamBoxes(teamId: string, boxes: AgentDevice[]): Promise<void> {
  for (const box of boxes) {
    await deleteBox(box.userId, box.deviceId, { force: true }).catch((error: unknown) => {
      logError('agent.box.team_delete_failed', error, {
        team_id: teamId,
        user_id: box.userId,
        device_id: box.deviceId,
      })
    })
  }
}

/**
 * Runs `deleteTeam`, then deletes the team's Boxes if it answered `deleted`. They are listed
 * first, so a list that cannot be read stops the delete while it can still be tried again.
 */
export async function deleteTeamWithBoxes<Result extends string>(
  teamId: string,
  deleteTeam: () => Promise<Result>,
): Promise<Result> {
  const boxes = await listTeamBoxes(teamId)
  const result = await deleteTeam()

  if (result === 'deleted') await deleteTeamBoxes(teamId, boxes)

  return result
}
