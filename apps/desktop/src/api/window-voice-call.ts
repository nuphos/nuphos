import type { VoiceCallGrant, VoiceUsage } from '../types/voice-call.ts'

/** The renderer's bridge to the backend's voice call routes. */
export type WindowVoiceCallApi = {
  voiceCallStart(teamId: string, sessionId: string): Promise<VoiceCallGrant>
  voiceCallRenew(teamId: string, callId: string): Promise<VoiceCallGrant>
  voiceCallEnd(
    teamId: string,
    callId: string,
    usage?: Record<string, number>,
  ): Promise<{ chargedSeconds: number }>
  voiceUsage(teamId: string): Promise<VoiceUsage>
}
