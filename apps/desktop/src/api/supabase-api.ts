import type { BindingShare } from '../lib/bindingShare.ts'

export const supabaseApi = {
  atlasListSupabaseIntegrations: (teamId: string) =>
    window.api.atlasListSupabaseIntegrations(teamId),
  atlasStartSupabaseOAuth: (teamId: string, share?: BindingShare) =>
    window.api.atlasStartSupabaseOAuth(teamId, share),
  atlasCancelSupabaseOAuth: (teamId: string) => window.api.atlasCancelSupabaseOAuth(teamId),
  atlasUnbindSupabaseIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindSupabaseIntegration(teamId, integrationId),
}
