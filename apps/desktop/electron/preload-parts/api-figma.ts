import type { BindingShare } from '../../src/lib/bindingShare'
import { ipcRenderer } from 'electron'

export const figmaApi = {
  atlasListFigmaIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listFigmaIntegrations', teamId),
  atlasStartFigmaOAuth: (teamId: string, share?: BindingShare) =>
    ipcRenderer.invoke('atlas:startFigmaOAuth', teamId, share),
  atlasCancelFigmaOAuth: (teamId: string) => ipcRenderer.invoke('atlas:cancelFigmaOAuth', teamId),
  atlasUnbindFigmaIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindFigmaIntegration', teamId, integrationId),
}
