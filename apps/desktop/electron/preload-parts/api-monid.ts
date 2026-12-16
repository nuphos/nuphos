import { ipcRenderer } from 'electron'

import type { BindingShare } from '../../src/lib/bindingShare'

export const monidApi = {
  atlasListMonidIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listMonidIntegrations', teamId),
  atlasBindMonidIntegration: (
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: BindingShare,
  ) => ipcRenderer.invoke('atlas:bindMonidIntegration', teamId, label, vaultItemName, share),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindMonidIntegration', teamId, integrationId),
}
