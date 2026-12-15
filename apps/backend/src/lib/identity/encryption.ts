// What an end-to-end encrypted team (nuphos/nuphos#7147) leaves the server able to do. Clients
// and server readers ask `capabilities`, never the state, so the rule lives in one place.

/** `enabling`: new records are encrypted while older ones migrate (#7151), which sets `on`. */
export type EncryptionState = 'off' | 'enabling' | 'on'

export type TeamEncryption = { state: EncryptionState; since: string | null }

export type TeamCapabilities = {
  /** Server-side conversation and memory search. */
  cloudSearch: boolean
  /** Message text in push notifications. */
  pushPreviews: boolean
  /** Titles the backend generates from conversation text. */
  serverTitles: boolean
  /** Live Voice sends audio to a realtime voice provider: `notice` means say so before a call. */
  liveVoice: 'available' | 'notice'
  /** Slack, Discord and other chat bridges, which post plaintext to a third party. */
  channelBridges: boolean
}

export function capabilities(state: EncryptionState = 'off'): TeamCapabilities {
  const plaintext = state === 'off'

  return {
    cloudSearch: plaintext,
    pushPreviews: plaintext,
    serverTitles: plaintext,
    liveVoice: plaintext ? 'available' : 'notice',
    channelBridges: plaintext,
  }
}

/** An `e2e1.` envelope (#7146): ciphertext a member's device or a computer sealed. */
export function isEnvelope(value: string): boolean {
  return /^e2e1\.\d+\.[\w-]+$/u.test(value)
}
