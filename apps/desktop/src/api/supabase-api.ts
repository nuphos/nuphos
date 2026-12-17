export const supabaseApi = {
  atlasListSupabaseIntegrations: (teamId: string) =>
    window.api.atlasListSupabaseIntegrations(teamId),
  atlasStartSupabaseOAuth: (teamId: string) => window.api.atlasStartSupabaseOAuth(teamId),
  atlasCancelSupabaseOAuth: (teamId: string) => window.api.atlasCancelSupabaseOAuth(teamId),
  atlasUnbindSupabaseIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindSupabaseIntegration(teamId, integrationId),
}
