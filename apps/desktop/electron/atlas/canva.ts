import { withShare } from './binding-access'
import { call } from './client'

import type { BindingShare } from './binding-access'

// A Canva account connected through Composio-managed OAuth. No token ever
// comes back from the backend; the view carries the Canva account it reached.
export type CanvaIntegration = {
  id: string
  label: string
  handle: string
  email: string | null
  authorizedBy: string
  createdAt?: string
}

export type CanvaOAuthStart = { authorizeUrl: string; state: string; expiresAt: string }

export async function listCanvaIntegrations(teamId: string): Promise<CanvaIntegration[]> {
  const data = await call<{ integrations: CanvaIntegration[] }>(
    'GET',
    `/teams/${teamId}/canva-integrations`,
  )

  return data.integrations ?? []
}

export async function startCanvaOAuth(
  teamId: string,
  share?: BindingShare,
): Promise<CanvaOAuthStart> {
  return call<CanvaOAuthStart>(
    'POST',
    `/teams/${teamId}/canva-integrations/start-oauth`,
    withShare({}, share),
    { retry: false },
  )
}

export async function cancelCanvaOAuth(teamId: string, state: string): Promise<void> {
  await call<void>(
    'DELETE',
    `/teams/${teamId}/canva-integrations/start-oauth/${encodeURIComponent(state)}`,
    undefined,
    { retry: false },
  )
}

export async function unbindCanvaIntegration(
  teamId: string,
  integrationId: string,
): Promise<void> {
  await call<void>('DELETE', `/teams/${teamId}/canva-integrations/${integrationId}`, undefined, {
    retry: false,
  })
}
