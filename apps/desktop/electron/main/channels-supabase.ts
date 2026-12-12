import * as atlas from '../atlas'
import * as supabaseInstall from '../supabase-install'

export const supabaseChannels = {
  'atlas:listSupabaseIntegrations': (_e: unknown, teamId: string) =>
    atlas.listSupabaseIntegrations(teamId),
  'atlas:startSupabaseOAuth': (_e: unknown, teamId: string, share?: atlas.BindingShare) =>
    supabaseInstall.startInstall(teamId, share),
  'atlas:cancelSupabaseOAuth': (_e: unknown, teamId: string) =>
    supabaseInstall.cancelPending(teamId),
  'atlas:unbindSupabaseIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindSupabaseIntegration(teamId, integrationId),
} as const
