import { z } from 'zod'

import { AppError } from '@/lib/errors'

import { listLocalVaultItems, readLocalVaultItem } from '../devices/local-runtime/instances'

import { withLabel } from './labeling'
import { onSelectedComputer } from './local-upload'

import type { LocalExecDevice, LocalExecTurn } from './local-tools'

const device = z
  .string()
  .optional()
  .describe('Selected device ID. Omit when only one device is available.')

// What the computer answered (not shared, offline, needs an update) reaches the agent.
const said = (error: unknown) => {
  if (error instanceof AppError) return { error: error.message }
  throw error
}

/**
 * The Vault items people shared with a selected computer. The computer opens them with its
 * own key; values never pass through Nuphos.
 */
export function createVaultTools(devices: LocalExecDevice[], turn: LocalExecTurn) {
  const onComputer = onSelectedComputer(devices, turn)
  // Offered only where the conversation may run commands, as checked when it listed them:
  // sharing an item to a computer is what lets its agents read it.
  const computer = (deviceId: string, actorId: string) => ({
    userId: devices.find((item) => item.deviceId === deviceId)?.ownerUserId ?? actorId,
    actorId,
    deviceId,
    teamId: turn.teamId,
  })

  return {
    vault_list: withLabel(
      {
        description:
          'List the Vault items people shared with a conversation-selected computer: each with its owner (userId and name) and item name, never a value. ' +
          'Pass a device ID as for local_exec. Read one with vault_get.',
        execute: ({ device: id }: { device?: string }) =>
          onComputer(id, 'vault_list', 'vault_list_failed', (deviceId, actorId) =>
            listLocalVaultItems(computer(deviceId, actorId)).catch(said),
          ),
      },
      { device },
      { onExecuteError: () => ({ error: 'vault_list_failed' }) },
    ),
    vault_get: withLabel(
      {
        description:
          'Open one Vault item shared with a conversation-selected computer, with that computer’s own key, into a file only its OS user can read. ' +
          'Returns {path} on that computer, never the value: use it there (for example `export TOKEN="$(cat <path>)"` in local_exec, or in your own shell when you run on that computer). ' +
          'Never print the value. Pass owner and item as vault_list lists them.',
        execute: ({ device: id, owner, item }: { device?: string; owner: string; item: string }) =>
          onComputer(id, `vault_get ${owner}/${item}`, 'vault_get_failed', (deviceId, actorId) =>
            readLocalVaultItem(computer(deviceId, actorId), { owner, item })
              .then((path) => ({ path }))
              .catch(said),
          ),
      },
      {
        owner: z
          .string()
          .regex(/^\w[\w-]{0,63}$/)
          .describe('The userId of the person who shared it, from vault_list.'),
        item: z
          .string()
          .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
          .describe('The item name, from vault_list.'),
        device,
      },
      { onExecuteError: () => ({ error: 'vault_get_failed' }) },
    ),
  }
}
