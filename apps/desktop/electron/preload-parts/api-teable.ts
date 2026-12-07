import { ipcRenderer } from 'electron'

export const teableApi = {
  atlasListTeableAccounts: (teamId: string) =>
    ipcRenderer.invoke('atlas:listTeableAccounts', teamId),
  atlasBindTeableAccount: (
    teamId: string,
    label: string,
    token: string,
    baseUrl?: string,
    share?: unknown,
  ) => ipcRenderer.invoke('atlas:bindTeableAccount', teamId, label, token, baseUrl, share),
  atlasUnbindTeableAccount: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('atlas:unbindTeableAccount', teamId, accountId),
  atlasListTeableBases: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('atlas:listTeableBases', teamId, accountId),
  atlasGetTeableAccountAccess: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('atlas:getTeableAccountAccess', teamId, accountId),
  atlasUpdateTeableAccountAccess: (teamId: string, accountId: string, access: unknown) =>
    ipcRenderer.invoke('atlas:updateTeableAccountAccess', teamId, accountId, access),
}
