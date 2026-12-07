import type { BindingShare } from '../lib/bindingShare.ts'
import type { BindingAccess } from '../types/k8s-core.ts'
import type { TeableAccount, TeableBase } from '../types/provider-accounts.ts'

export type WindowTeableApi = {
  atlasListTeableAccounts(teamId: string): Promise<TeableAccount[]>
  atlasBindTeableAccount(
    teamId: string,
    label: string,
    token: string,
    baseUrl?: string,
    share?: BindingShare,
  ): Promise<TeableAccount>
  atlasUnbindTeableAccount(teamId: string, accountId: string): Promise<void>
  atlasListTeableBases(teamId: string, accountId: string): Promise<TeableBase[]>
  atlasGetTeableAccountAccess(teamId: string, accountId: string): Promise<BindingAccess>
  atlasUpdateTeableAccountAccess(
    teamId: string,
    accountId: string,
    access: Pick<BindingAccess, 'memberAllowList'>,
  ): Promise<BindingAccess>
}
