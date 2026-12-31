import { ipcRenderer } from 'electron'

export const canvaApi = {
  atlasListCanvaIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listCanvaIntegrations', teamId),
  atlasStartCanvaOAuth: (teamId: string) => ipcRenderer.invoke('atlas:startCanvaOAuth', teamId),
  atlasCancelCanvaOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelCanvaOAuth', teamId),
  atlasUnbindCanvaIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindCanvaIntegration', teamId, integrationId),
}
