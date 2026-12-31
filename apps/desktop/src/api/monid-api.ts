export const monidApi = {
  atlasListMonidIntegrations: (teamId: string) => window.api.atlasListMonidIntegrations(teamId),
  atlasBindMonidIntegration: (teamId: string, label: string, vaultItemName: string) =>
    window.api.atlasBindMonidIntegration(teamId, label, vaultItemName),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindMonidIntegration(teamId, integrationId),
  atlasGetGoogleMeetAutoJoin: (teamId: string) => window.api.atlasGetGoogleMeetAutoJoin(teamId),
  atlasUpdateGoogleMeetAutoJoin: (
    teamId: string,
    body: { enabled: boolean; botSessionId?: string | null; credentialId?: string | null },
  ) => window.api.atlasUpdateGoogleMeetAutoJoin(teamId, body),
}
