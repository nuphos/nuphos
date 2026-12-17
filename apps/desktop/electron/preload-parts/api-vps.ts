import { ipcRenderer } from 'electron'

/** Linode and Hetzner accounts. */
export const vpsApi = {
  atlasListLinodeAccounts: (teamId: string) =>
    ipcRenderer.invoke('atlas:listLinodeAccounts', teamId),
  atlasBindLinodeAccount: (teamId: string, label: string, token: string) =>
    ipcRenderer.invoke('atlas:bindLinodeAccount', teamId, label, token),
  atlasUnbindLinodeAccount: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('atlas:unbindLinodeAccount', teamId, accountId),
  atlasListHetznerAccounts: (teamId: string) =>
    ipcRenderer.invoke('atlas:listHetznerAccounts', teamId),
  atlasBindHetznerAccount: (teamId: string, label: string, token: string) =>
    ipcRenderer.invoke('atlas:bindHetznerAccount', teamId, label, token),
  atlasUnbindHetznerAccount: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('atlas:unbindHetznerAccount', teamId, accountId),
  atlasListHetznerServers: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('atlas:listHetznerServers', teamId, accountId),
}
