import type { SupabaseBindResult, SupabaseIntegration } from '../types/supabase.ts'

export type WindowSupabaseApi = {
  atlasListSupabaseIntegrations(teamId: string): Promise<SupabaseIntegration[]>
  atlasStartSupabaseOAuth(teamId: string): Promise<SupabaseBindResult>
  atlasCancelSupabaseOAuth(teamId: string): Promise<void>
  atlasUnbindSupabaseIntegration(teamId: string, integrationId: string): Promise<void>
}
