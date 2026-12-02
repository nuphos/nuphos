import type { BindingShare } from '../lib/bindingShare.ts'

export const vercelApi = {
  atlasListVercelIntegrations: (teamId: string) => window.api.atlasListVercelIntegrations(teamId),
  atlasStartVercelOAuth: (teamId: string, share?: BindingShare) =>
    window.api.atlasStartVercelOAuth(teamId, share),
  atlasCancelVercelOAuth: (teamId: string) => window.api.atlasCancelVercelOAuth(teamId),
  atlasUnbindVercelIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindVercelIntegration(teamId, integrationId),
}
