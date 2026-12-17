export const monidApi = {
  atlasListMonidIntegrations: (teamId: string) => window.api.atlasListMonidIntegrations(teamId),
  atlasBindMonidIntegration: (teamId: string, label: string, vaultItemName: string) =>
    window.api.atlasBindMonidIntegration(teamId, label, vaultItemName),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindMonidIntegration(teamId, integrationId),
}
