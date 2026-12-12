import { withShare } from './binding-access'
import { call } from './client'

import type { BindingShare } from './binding-access'

// A Figma account connected through Composio-managed OAuth. No token ever
// comes back from the backend; the view carries the Figma account it reached.
export type FigmaIntegration = {
  id: string
  label: string
  handle: string
  email: string | null
  authorizedBy: string
  createdAt?: string
}

export type FigmaOAuthStart = { authorizeUrl: string; state: string; expiresAt: string }

export async function listFigmaIntegrations(teamId: string): Promise<FigmaIntegration[]> {
  const data = await call<{ integrations: FigmaIntegration[] }>(
    'GET',
    `/teams/${teamId}/figma-integrations`,
  )

  return data.integrations ?? []
}

export async function startFigmaOAuth(
  teamId: string,
  share?: BindingShare,
): Promise<FigmaOAuthStart> {
  return call<FigmaOAuthStart>(
    'POST',
    `/teams/${teamId}/figma-integrations/start-oauth`,
    withShare({}, share),
    { retry: false },
  )
}

export async function cancelFigmaOAuth(teamId: string, state: string): Promise<void> {
  await call<void>(
    'DELETE',
    `/teams/${teamId}/figma-integrations/start-oauth/${encodeURIComponent(state)}`,
    undefined,
    { retry: false },
  )
}

export async function unbindFigmaIntegration(teamId: string, integrationId: string): Promise<void> {
  await call<void>('DELETE', `/teams/${teamId}/figma-integrations/${integrationId}`, undefined, {
    retry: false,
  })
}
