import * as atlas from '../atlas'
import * as canvaInstall from '../canva-install'

export const canvaChannels = {
  'atlas:listCanvaIntegrations': (_e: unknown, teamId: string) =>
    atlas.listCanvaIntegrations(teamId),
  'atlas:startCanvaOAuth': (_e: unknown, teamId: string, share?: atlas.BindingShare) =>
    canvaInstall.startInstall(teamId, share),
  'atlas:cancelCanvaOAuth': (_e: unknown, teamId: string) => canvaInstall.cancelPending(teamId),
  'atlas:unbindCanvaIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindCanvaIntegration(teamId, integrationId),
} as const
