export const figmaApi = {
  atlasListFigmaIntegrations: (teamId: string) => window.api.atlasListFigmaIntegrations(teamId),
  atlasStartFigmaOAuth: (teamId: string) => window.api.atlasStartFigmaOAuth(teamId),
  atlasCancelFigmaOAuth: (teamId: string) => window.api.atlasCancelFigmaOAuth(teamId),
  atlasUnbindFigmaIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindFigmaIntegration(teamId, integrationId),
}
