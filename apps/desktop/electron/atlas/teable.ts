import { withShare } from './binding-access'
import { call } from './client'

import type { BindingShare } from './binding-access'
import type { BindingAccess } from './teams'

export type TeableAccount = {
  id: string
  label: string
  baseUrl: string
  createdAt?: string
}

export type TeableBase = {
  id: string
  name: string
  spaceId?: string | null
}

export async function listTeableAccounts(teamId: string): Promise<TeableAccount[]> {
  const data = await call<{ accounts: TeableAccount[] }>('GET', `/teams/${teamId}/teable-accounts`)

  return data.accounts ?? []
}

export async function bindTeableAccount(
  teamId: string,
  label: string,
  token: string,
  baseUrl?: string,
  share?: BindingShare,
): Promise<TeableAccount> {
  return call<TeableAccount>(
    'POST',
    `/teams/${teamId}/teable-accounts`,
    withShare(baseUrl ? { label, token, baseUrl } : { label, token }, share),
    { retry: false },
  )
}

export async function listTeableBases(teamId: string, accountId: string): Promise<TeableBase[]> {
  const data = await call<{ bases: TeableBase[] }>(
    'GET',
    `/teams/${teamId}/teable-accounts/${accountId}/bases`,
  )

  return data.bases ?? []
}

export async function unbindTeableAccount(teamId: string, accountId: string): Promise<void> {
  await call<void>('DELETE', `/teams/${teamId}/teable-accounts/${accountId}`, undefined, {
    retry: false,
  })
}

export async function getTeableAccountAccess(
  teamId: string,
  accountId: string,
): Promise<BindingAccess> {
  return call<BindingAccess>('GET', `/teams/${teamId}/teable-accounts/${accountId}/access`)
}

export async function updateTeableAccountAccess(
  teamId: string,
  accountId: string,
  access: Pick<BindingAccess, 'memberAllowList'>,
): Promise<BindingAccess> {
  return call<BindingAccess>('PUT', `/teams/${teamId}/teable-accounts/${accountId}/access`, access)
}
