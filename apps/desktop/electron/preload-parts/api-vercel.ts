import { ipcRenderer } from 'electron'

export const vercelApi = {
  atlasListVercelIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listVercelIntegrations', teamId),
  atlasStartVercelOAuth: (teamId: string) => ipcRenderer.invoke('atlas:startVercelOAuth', teamId),
  atlasCancelVercelOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelVercelOAuth', teamId),
  atlasUnbindVercelIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindVercelIntegration', teamId, integrationId),
}
