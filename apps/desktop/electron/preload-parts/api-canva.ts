import type { BindingShare } from '../../src/lib/bindingShare'
import { ipcRenderer } from 'electron'

export const canvaApi = {
  atlasListCanvaIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listCanvaIntegrations', teamId),
  atlasStartCanvaOAuth: (teamId: string, share?: BindingShare) =>
    ipcRenderer.invoke('atlas:startCanvaOAuth', teamId, share),
  atlasCancelCanvaOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelCanvaOAuth', teamId),
  atlasUnbindCanvaIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindCanvaIntegration', teamId, integrationId),
}
