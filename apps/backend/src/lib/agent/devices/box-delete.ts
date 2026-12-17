import { destroyBox } from '@/lib/agent/devices/box-instabox'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { holderChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { revokeOpenRouterKey } from '@/lib/agent/devices/box-openrouter'
import {
  deleteAgentDevice,
  getAgentDevice,
  revokeAgentDeviceCredential,
} from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { computerHoldsLastKey, retireComputerVaultKeys } from '@/lib/vault-last-key'

import type { AgentDevice } from '@/lib/agent/devices/store'

/** Refuses, before anything is deleted, a Box whose Vault key is the only one an item has. */
export async function requireNoLastVaultKey(userId: string, deviceId: string): Promise<void> {
  if (await computerHoldsLastKey(userId, deviceId)) {
    throw new AppError(
      409,
      'vault_last_device',
      'Share or delete the Vault items only this Box can open before deleting it',
    )
  }
}

/**
 * Deletes a Box: kills the machine, drops its Vault keys, closes its tunnel, removes its row,
 * then revokes the OpenRouter key Nuphos gave it. A Box holding the only key to a Vault item
 * is refused first, unless `force`, and a machine still pausing throws before anything is
 * revoked, so the Box stays usable. False when the machine may still run at the provider.
 */
export async function deleteBox(
  userId: string,
  deviceId: string,
  { force = false }: { force?: boolean } = {},
): Promise<boolean> {
  if (!force) await requireNoLastVaultKey(userId, deviceId)
  const keyHash = (await getAgentDevice(userId, deviceId))?.box?.openRouterKeyHash
  const killed = await destroyBox(userId, deviceId)

  // Before its row goes, so a failure here leaves the Box to delete again.
  await retireComputerVaultKeys(userId, deviceId)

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
