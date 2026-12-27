import type { GoogleMeetAutoJoinState, MonidIntegration } from '../types/app-misc.ts'

export type WindowMonidApi = {
  atlasListMonidIntegrations(teamId: string): Promise<MonidIntegration[]>
  atlasBindMonidIntegration(
    teamId: string,
    label: string,
    vaultItemName: string,
  ): Promise<MonidIntegration>
  atlasUnbindMonidIntegration(teamId: string, integrationId: string): Promise<void>
  atlasGetGoogleMeetAutoJoin(teamId: string): Promise<GoogleMeetAutoJoinState>
  atlasUpdateGoogleMeetAutoJoin(
    teamId: string,
    body: { enabled: boolean; botSessionId?: string | null; credentialId?: string | null },
  ): Promise<GoogleMeetAutoJoinState>
}
