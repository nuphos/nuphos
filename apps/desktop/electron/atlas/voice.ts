import { call, callMultipart } from './client'

import type { VoiceCallGrant, VoiceUsage } from '../../src/types/voice-call'

/**
 * A composer recording, transcribed by the backend's Whisper route — the same
 * one the iOS and Android apps use. Its errors keep their codes
 * (`subscription_required`, `voice_unavailable`, `recording_too_large`,
 * `transcription_failed`) for the renderer's toast.
 */
export async function voiceTranscribe(
  teamId: string,
  file: { filename: string; bytes: Uint8Array; contentType?: string },
  prompt?: string,
): Promise<{ text: string; language: string | null }> {
  return callMultipart(
    `/teams/${encodeURIComponent(teamId)}/voice-transcriptions`,
    prompt ? { prompt } : {},
    file,
    { timeoutMs: 90_000 },
  )
}

/** Throws the backend's refusal when the team's recordings would not be transcribed. */
export async function voiceAccess(teamId: string): Promise<void> {
  return call('GET', `/teams/${encodeURIComponent(teamId)}/voice-transcriptions/access`)
}

const voiceCalls = (teamId: string) => `/teams/${encodeURIComponent(teamId)}/voice-calls`

/**
 * Starts a live voice call with the conversation `sessionId`. It is not retried: a
 * start whose answer was lost would leave a second call holding the team's minutes.
 */
export async function voiceCallStart(teamId: string, sessionId: string): Promise<VoiceCallGrant> {
  return call('POST', voiceCalls(teamId), { sessionId }, { retry: false })
}

/** A token for the call's next connection. */
export async function voiceCallRenew(teamId: string, callId: string): Promise<VoiceCallGrant> {
  return call('POST', `${voiceCalls(teamId)}/${encodeURIComponent(callId)}/renew`)
}

/**
 * Ends the call with the Live session's usage totals. Each token's time was charged when
 * it was granted, so `chargedSeconds` is what the whole call cost.
 */
export async function voiceCallEnd(
  teamId: string,
  callId: string,
  usage?: Record<string, number>,
): Promise<{ chargedSeconds: number }> {
  return call(
    'POST',
    `${voiceCalls(teamId)}/${encodeURIComponent(callId)}/end`,
    usage ? { usage } : {},
  )
}

export async function voiceUsage(teamId: string): Promise<VoiceUsage> {
  return call('GET', `/teams/${encodeURIComponent(teamId)}/voice-usage`)
}
