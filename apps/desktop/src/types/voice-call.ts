/** One stretch of a live voice call: a Gemini Live token good until `expiresAt` (#7096). */
export type VoiceCallGrant = {
  callId: string
  token: string
  websocketUrl: string
  /** `models/…`, which the Live setup message must name. */
  model: string
  expiresAt: string
  /** The team's minutes left this month beyond this stretch, in seconds; null when unlimited. */
  remainingSeconds: number | null
}

/** This month's live voice use, for Settings. */
export type VoiceUsage = {
  available: boolean
  subscribed: boolean
  usedSeconds: number
  limitSeconds: number | null
  resetsAt: string
  billingUrl: string | null
}
