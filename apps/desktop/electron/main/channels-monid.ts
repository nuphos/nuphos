import * as atlas from '../atlas'

export const monidChannels = {
  'atlas:listMonidIntegrations': (_e: unknown, teamId: string) =>
    atlas.listMonidIntegrations(teamId),
  'atlas:bindMonidIntegration': (
    _e: unknown,
    teamId: string,
    label: string,
    vaultItemName: string,
  ) => atlas.bindMonidIntegration(teamId, label, vaultItemName),
  'atlas:unbindMonidIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindMonidIntegration(teamId, integrationId),
  'atlas:getGoogleMeetAutoJoin': (_e: unknown, teamId: string) =>
    atlas.getGoogleMeetAutoJoin(teamId),
  'atlas:updateGoogleMeetAutoJoin': (
    _e: unknown,
    teamId: string,
    body: { enabled: boolean; botSessionId?: string | null; credentialId?: string | null },
  ) => atlas.updateGoogleMeetAutoJoin(teamId, body),
} as const
