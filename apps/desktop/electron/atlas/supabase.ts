import { withShare } from './binding-access'
import { call } from './client'

import type { BindingShare } from './binding-access'

// A Supabase account connected through Composio-managed OAuth. No token ever
// comes back from the backend; the view carries the Supabase account it reached.
export type SupabaseIntegration = {
  id: string
  label: string
  handle: string
  email: string | null
  authorizedBy: string
  createdAt?: string
}

export type SupabaseOAuthStart = { authorizeUrl: string; state: string; expiresAt: string }

export async function listSupabaseIntegrations(teamId: string): Promise<SupabaseIntegration[]> {
  const data = await call<{ integrations: SupabaseIntegration[] }>(
    'GET',
    `/teams/${teamId}/supabase-integrations`,
  )

  return data.integrations ?? []
}

export async function startSupabaseOAuth(
  teamId: string,
  share?: BindingShare,
): Promise<SupabaseOAuthStart> {
  return call<SupabaseOAuthStart>(
    'POST',
    `/teams/${teamId}/supabase-integrations/start-oauth`,
    withShare({ writeConsent: true }, share),
    { retry: false },
  )
}

export async function cancelSupabaseOAuth(teamId: string, state: string): Promise<void> {
  await call<void>(
    'DELETE',
    `/teams/${teamId}/supabase-integrations/start-oauth/${encodeURIComponent(state)}`,
    undefined,
    { retry: false },
  )
}

export async function unbindSupabaseIntegration(
  teamId: string,
  integrationId: string,
): Promise<void> {
  await call<void>('DELETE', `/teams/${teamId}/supabase-integrations/${integrationId}`, undefined, {
    retry: false,
  })
}
