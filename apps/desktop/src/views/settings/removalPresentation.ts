import { t } from '../../i18n/index.ts'

import { isOwner } from './boxPresentation.ts'

import type { AgentDevice, TeamComputer } from '../../api/device-types'

/** Shown when the backend gives no reason, e.g. an older backend without the route. */
const REMOVE_FALLBACK = t('Could not remove it. Update Nuphos and try again.')

const boxDeletion = (name: string) => ({
  title: t('Delete {name}?', { name }),
  action: t('Delete'),
  confirm: t('Delete computer'),
  error: t('Could not delete computer'),
  description: t(
    "This permanently deletes the computer, its files and its runtimes' sign-ins, and stops tasks running on it. Task history stays in Nuphos.",
  ),
})

/** How a machine is removed, any time: a Box is deleted, a computer forgotten. */
export function removal(device: AgentDevice) {
  // A backend from before `canDelete` lets its owner.
  const always = { allowed: device.canDelete ?? isOwner(device), fallback: REMOVE_FALLBACK }

  if (device.box) return { ...always, ...boxDeletion(device.label) }

  return {
    ...always,
    title: t('Remove {name}?', { name: device.label }),
    action: t('Remove computer'),
    confirm: t('Remove computer'),
    error: t('Could not remove computer'),
    description: device.online
      ? t(
          '{name} is online. Removing it disconnects it now and stops any task running on it. Tasks it ran stay in Nuphos. To add it back, open Nuphos on that computer.',
          { name: device.label },
        )
      : t(
          'This removes the computer and its runtimes from Nuphos. Opening Nuphos on it registers it again. Your task history stays in Nuphos.',
        ),
  }
}

/** How an administrator removes one: a Box is deleted, a member's own computer only leaves the team.
 *  Labels repeat within a team, so `owner` is part of the name. */
export function teamRemoval({ box, label }: Pick<TeamComputer, 'box' | 'label'>, owner: string) {
  const name = `${label} (${owner})`

  if (box) return boxDeletion(name)

  return {
    title: t('Remove {name}?', { name }),
    action: t('Remove'),
    confirm: t('Remove computer'),
    error: t('Could not remove computer'),
    description: t(
      'Teammates can no longer use this computer. It stays with its owner, with its files and sign-ins.',
    ),
  }
}
