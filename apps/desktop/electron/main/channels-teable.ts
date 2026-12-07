import * as atlas from '../atlas'

export const teableChannels = {
  'atlas:listTeableAccounts': (_e: unknown, teamId: string) => atlas.listTeableAccounts(teamId),
  'atlas:bindTeableAccount': (
    _e: unknown,
    teamId: string,
    label: string,
    token: string,
    baseUrl?: string,
    share?: atlas.BindingShare,
  ) => atlas.bindTeableAccount(teamId, label, token, baseUrl, share),
  'atlas:unbindTeableAccount': (_e: unknown, teamId: string, accountId: string) =>
    atlas.unbindTeableAccount(teamId, accountId),
  'atlas:listTeableBases': (_e: unknown, teamId: string, accountId: string) =>
    atlas.listTeableBases(teamId, accountId),
  'atlas:getTeableAccountAccess': (_e: unknown, teamId: string, accountId: string) =>
    atlas.getTeableAccountAccess(teamId, accountId),
  'atlas:updateTeableAccountAccess': (
    _e: unknown,
    teamId: string,
    accountId: string,
    access: Pick<atlas.BindingAccess, 'memberAllowList'>,
  ) => atlas.updateTeableAccountAccess(teamId, accountId, access),
} as const
