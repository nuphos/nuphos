import { boundedInt, optional } from './env'

/**
 * Voice input: the deployment's OpenAI key transcribes for subscribed teams; unset turns it off.
 * Live voice calls: the deployment's Gemini key mints Live API tokens; unset turns them off.
 */
export type VoiceConfig = {
  openaiApiKey?: string
  openaiBaseUrl: string
  live?: {
    geminiApiKey: string
    model: string
    /** Minutes a month a team without its own `voiceMinutesLimit` may talk; unset is unlimited. */
    defaultMonthlyMinutes?: number
    /** The longest one call may last. */
    callMaxMinutes: number
  }
}

export function voiceConfig(): VoiceConfig {
  const openaiApiKey = optional('OPENAI_API_KEY')?.trim()
  // A stand-in Whisper for tests; OpenAI's own API otherwise.
  const openaiBaseUrl = optional('OPENAI_BASE_URL')?.trim() || 'https://api.openai.com/v1'
  const geminiApiKey = optional('GEMINI_API_KEY')?.trim()

  return {
    ...(openaiApiKey ? { openaiApiKey } : {}),
    openaiBaseUrl,
    ...(geminiApiKey ? { live: liveConfig(geminiApiKey) } : {}),
  }
}

function liveConfig(geminiApiKey: string): NonNullable<VoiceConfig['live']> {
  return {
    geminiApiKey,
    model: optional('GEMINI_LIVE_MODEL')?.trim() || 'gemini-3.8-live',
    ...(optional('VOICE_CALL_MONTHLY_MINUTES')
      ? {
          defaultMonthlyMinutes: boundedInt('VOICE_CALL_MONTHLY_MINUTES', 0, {
            min: 0,
            max: 1_000_000,
          }),
        }
      : {}),
    callMaxMinutes: boundedInt('VOICE_CALL_MAX_MINUTES', 30, { min: 1, max: 600 }),
  }
}
