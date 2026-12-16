import * as atlas from '../atlas'

export const monidChannels = {
  'atlas:listMonidIntegrations': (_e: unknown, teamId: string) =>
    atlas.listMonidIntegrations(teamId),
  'atlas:bindMonidIntegration': (
    _e: unknown,
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: atlas.BindingShare,
  ) => atlas.bindMonidIntegration(teamId, label, vaultItemName, share),
  'atlas:unbindMonidIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindMonidIntegration(teamId, integrationId),
} as const
