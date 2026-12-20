import { call } from './client'

import type { GoogleMeetAutoJoinState } from '../../src/types/app-misc'

export async function getGoogleMeetAutoJoin(teamId: string): Promise<GoogleMeetAutoJoinState> {
  return call<GoogleMeetAutoJoinState>('GET', `/teams/${teamId}/meetings/auto-join`)
}

export async function updateGoogleMeetAutoJoin(
  teamId: string,
  body: { enabled: boolean; botSessionId?: string | null; credentialId?: string | null },
): Promise<GoogleMeetAutoJoinState> {
  return call<GoogleMeetAutoJoinState>('PUT', `/teams/${teamId}/meetings/auto-join`, body, {
    retry: false,
  })
}
