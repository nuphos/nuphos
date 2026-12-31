export const canvaApi = {
  atlasListCanvaIntegrations: (teamId: string) => window.api.atlasListCanvaIntegrations(teamId),
  atlasStartCanvaOAuth: (teamId: string) => window.api.atlasStartCanvaOAuth(teamId),
  atlasCancelCanvaOAuth: (teamId: string) => window.api.atlasCancelCanvaOAuth(teamId),
  atlasUnbindCanvaIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindCanvaIntegration(teamId, integrationId),
}
