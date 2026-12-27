import { ipcRenderer } from 'electron'

export const monidApi = {
  atlasListMonidIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listMonidIntegrations', teamId),
  atlasBindMonidIntegration: (teamId: string, label: string, vaultItemName: string) =>
    ipcRenderer.invoke('atlas:bindMonidIntegration', teamId, label, vaultItemName),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindMonidIntegration', teamId, integrationId),
  atlasGetGoogleMeetAutoJoin: (teamId: string) =>
    ipcRenderer.invoke('atlas:getGoogleMeetAutoJoin', teamId),
  atlasUpdateGoogleMeetAutoJoin: (
    teamId: string,
    body: { enabled: boolean; botSessionId?: string | null; credentialId?: string | null },
  ) => ipcRenderer.invoke('atlas:updateGoogleMeetAutoJoin', teamId, body),
}
