import type { BindingShare } from '../lib/bindingShare.ts'

export const canvaApi = {
  atlasListCanvaIntegrations: (teamId: string) => window.api.atlasListCanvaIntegrations(teamId),
  atlasStartCanvaOAuth: (teamId: string, share?: BindingShare) =>
    window.api.atlasStartCanvaOAuth(teamId, share),
  atlasCancelCanvaOAuth: (teamId: string) => window.api.atlasCancelCanvaOAuth(teamId),
  atlasUnbindCanvaIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindCanvaIntegration(teamId, integrationId),
}
