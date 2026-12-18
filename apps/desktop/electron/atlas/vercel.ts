import { withShare } from './binding-access'
import { call } from './client'

import type { BindingShare } from './binding-access'

// A Vercel account connected through Composio-managed OAuth. No token ever
// comes back from the backend; the view carries the Vercel account it reached.
export type VercelIntegration = {
  id: string
  label: string
  handle: string
  email: string | null
  authorizedBy: string
  createdAt?: string
}

export type VercelOAuthStart = { authorizeUrl: string; state: string; expiresAt: string }

export async function listVercelIntegrations(teamId: string): Promise<VercelIntegration[]> {
  const data = await call<{ integrations: VercelIntegration[] }>(
    'GET',
    `/teams/${teamId}/vercel-integrations`,
  )

  return data.integrations ?? []
}

export async function startVercelOAuth(
  teamId: string,
  share?: BindingShare,
): Promise<VercelOAuthStart> {
  return call<VercelOAuthStart>(
    'POST',
    `/teams/${teamId}/vercel-integrations/start-oauth`,
    withShare({ writeConsent: true }, share),
    { retry: false },
  )
}

export async function cancelVercelOAuth(teamId: string, state: string): Promise<void> {
  await call<void>(
    'DELETE',
    `/teams/${teamId}/vercel-integrations/start-oauth/${encodeURIComponent(state)}`,
    undefined,
    { retry: false },
  )
}

export async function unbindVercelIntegration(
  teamId: string,
  integrationId: string,
): Promise<void> {
  await call<void>('DELETE', `/teams/${teamId}/vercel-integrations/${integrationId}`, undefined, {
    retry: false,
  })
}
