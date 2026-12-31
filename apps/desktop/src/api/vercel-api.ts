export const vercelApi = {
  atlasListVercelIntegrations: (teamId: string) => window.api.atlasListVercelIntegrations(teamId),
  atlasStartVercelOAuth: (teamId: string) => window.api.atlasStartVercelOAuth(teamId),
  atlasCancelVercelOAuth: (teamId: string) => window.api.atlasCancelVercelOAuth(teamId),
  atlasUnbindVercelIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindVercelIntegration(teamId, integrationId),
}
