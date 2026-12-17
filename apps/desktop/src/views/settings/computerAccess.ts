import { parseAtlasError } from '../../api/errors.ts'
import { t } from '../../i18n/index.ts'

import type { LocalShareInput } from '../../api/device-types.ts'

/** Whether one teammate may use someone's computer. Since #7535 there is no separate manager. */
export type AccessRole = 'none' | 'use'

export const ACCESS_ROLE_LABEL: Record<AccessRole, string> = {
  none: t('No access'),
  use: t('Use'),
}

/** Each teammate's role as stored: a manager kept by an older backend uses it like anyone. */
export function initialRoles(
  share: Pick<LocalShareInput, 'userIds'>,
  managerIds: readonly string[] = [],
): Map<string, AccessRole> {
  return new Map([...share.userIds, ...managerIds].map((id) => [id, 'use' as const]))
}

/** A teammate's role as shown: with everyone allowed, no one reads as having no access. */
export function shownRole(role: AccessRole | undefined, everyone: boolean): AccessRole {
  return role === 'use' || everyone ? 'use' : 'none'
}

/** The roles the owner may pick: with everyone allowed, no one can be left out. */
export function roleOptions(everyone: boolean): AccessRole[] {
  return everyone ? ['use'] : ['none', 'use']
}

/**
 * The request that saves these roles. It sends back the former managers still allowed, so their
 * released apps keep showing what they did, and drops the rest: a backend from before #7535 keeps
 * the managers a request leaves out, so a former manager set to No access would keep using it.
 */
export function shareRequest(
  roles: ReadonlyMap<string, AccessRole>,
  everyone: boolean,
  managerIds: readonly string[] = [],
): LocalShareInput {
  const userIds = [...roles].filter(([, role]) => role === 'use').map(([id]) => id)
  const level = everyone || userIds.length > 0 ? 'full' : 'off'

  return {
    level,
    everyone,
    userIds,
    managerIds: level === 'off' ? [] : managerIds.filter((id) => everyone || userIds.includes(id)),
  }
}

/** Someone changed who may use it since the dialog loaded; saving would undo that. */
export function accessChanged(error: unknown): boolean {
  return parseAtlasError(error).code === 'access_changed'
}
