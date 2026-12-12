import * as atlas from '../atlas'
import * as figmaInstall from '../figma-install'

export const figmaChannels = {
  'atlas:listFigmaIntegrations': (_e: unknown, teamId: string) =>
    atlas.listFigmaIntegrations(teamId),
  'atlas:startFigmaOAuth': (_e: unknown, teamId: string, share?: atlas.BindingShare) =>
    figmaInstall.startInstall(teamId, share),
  'atlas:cancelFigmaOAuth': (_e: unknown, teamId: string) => figmaInstall.cancelPending(teamId),
  'atlas:unbindFigmaIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindFigmaIntegration(teamId, integrationId),
} as const
