import type { BindingShare } from '../lib/bindingShare.ts'

export const figmaApi = {
  atlasListFigmaIntegrations: (teamId: string) => window.api.atlasListFigmaIntegrations(teamId),
  atlasStartFigmaOAuth: (teamId: string, share?: BindingShare) =>
    window.api.atlasStartFigmaOAuth(teamId, share),
  atlasCancelFigmaOAuth: (teamId: string) => window.api.atlasCancelFigmaOAuth(teamId),
  atlasUnbindFigmaIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindFigmaIntegration(teamId, integrationId),
}
