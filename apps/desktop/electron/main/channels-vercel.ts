import * as atlas from '../atlas'
import * as vercelInstall from '../vercel-install'

export const vercelChannels = {
  'atlas:listVercelIntegrations': (_e: unknown, teamId: string) =>
    atlas.listVercelIntegrations(teamId),
  'atlas:startVercelOAuth': (_e: unknown, teamId: string, share?: atlas.BindingShare) =>
    vercelInstall.startInstall(teamId, share),
  'atlas:cancelVercelOAuth': (_e: unknown, teamId: string) => vercelInstall.cancelPending(teamId),
  'atlas:unbindVercelIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindVercelIntegration(teamId, integrationId),
} as const
