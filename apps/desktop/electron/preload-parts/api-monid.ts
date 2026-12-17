import { ipcRenderer } from 'electron'

export const monidApi = {
  atlasListMonidIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listMonidIntegrations', teamId),
  atlasBindMonidIntegration: (teamId: string, label: string, vaultItemName: string) =>
    ipcRenderer.invoke('atlas:bindMonidIntegration', teamId, label, vaultItemName),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindMonidIntegration', teamId, integrationId),
}
