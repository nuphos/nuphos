import type { BindingShare } from '../lib/bindingShare.ts'

export const monidApi = {
  atlasListMonidIntegrations: (teamId: string) => window.api.atlasListMonidIntegrations(teamId),
  atlasBindMonidIntegration: (
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: BindingShare,
  ) => window.api.atlasBindMonidIntegration(teamId, label, vaultItemName, share),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindMonidIntegration(teamId, integrationId),
}
