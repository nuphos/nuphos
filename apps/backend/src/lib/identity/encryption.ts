// What an end-to-end encrypted team (nuphos/nuphos#7147) leaves the server able to do. Clients
// and server readers ask `capabilities`, never the state, so the rule lives in one place.

/** `enabling`: new records are encrypted while older ones migrate (#7151), which sets `on`. */
export type EncryptionState = 'off' | 'enabling' | 'on'

export type TeamEncryption = { state: EncryptionState; since: string | null }

export type TeamCapabilities = {
  /** Server-side conversation and memory search. */
  cloudSearch: boolean
  /** Agent memory: the `save_memory` / `memory_get` tools and what the prompt says about them. */
  memory: boolean
  /** Message text in push notifications. */
  pushPreviews: boolean
  /** Titles the backend generates from conversation text. */
  serverTitles: boolean
  /** Live Voice sends audio to a realtime voice provider: `notice` means say so before a call. */
  liveVoice: 'available' | 'notice'
  /** Slack, Discord and other chat bridges, which post plaintext to a third party. */
  channelBridges: boolean
  /** Turns a computer reads as they come; otherwise each names its place to open and seal in. */
  plaintextTurns: boolean
}

/** `memoryOff` is an administrator's choice (#7802); an encrypted team has no memory either way. */
export function capabilities(state: EncryptionState = 'off', memoryOff = false): TeamCapabilities {
  const plaintext = state === 'off'

  return {
    cloudSearch: plaintext,
    memory: plaintext && !memoryOff,
    pushPreviews: plaintext,
    serverTitles: plaintext,
    liveVoice: plaintext ? 'available' : 'notice',
    channelBridges: plaintext,
    plaintextTurns: plaintext,
  }
}

/**
 * One or more `e2e1.` envelopes (#7146): ciphertext a member's device or a computer sealed.
 * A computer seals an agent's reply chunk by chunk, so its stored text is envelopes back to
 * back; a `.` appears only in their prefixes, so a reader splits before each `e2e1.<version>.`.
 * A payload holds at least salt, nonce and tag: 44 bytes, 59 characters of base64url.
 */
const ENVELOPES = /^(?:e2e1\.[1-9]\d{0,3}\.[\w-]{59,})+$/

/**
 * Runs of envelopes back to back inside other text; each envelope starts at an `e2e1.`. A run
 * that belongs to another conversation than the text around it follows that one's name.
 */
export const ENVELOPE_RUNS =
  // eslint-disable-next-line sonarjs/regex-complexity -- the simpler forms miss a long payload or end it in the wrong place
  /(?:sealed-for:[\w-]+:|(?<![\w-]))((?:e2e1\.[1-9]\d{0,3}\.[\w-]{59}[\w-]*)+)(?<!e2e1(?=\.))(?!(?!e2e1\.)[\w-])/g

/**
 * `text` with its envelopes named as sealed for `conversationId`, for a reader outside it: an
 * agent given a chat's posts, or a chat that records a typed answer. One already named keeps its
 * name. Inside other text, the reader opens them as JSON text.
 */
export const sealedFor = (conversationId: string, text: string) =>
  text.replace(ENVELOPE_RUNS, (whole, run: string) =>
    whole === run ? `sealed-for:${conversationId}:${run}` : whole,
  )

const CONVERSATION_ID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/

/**
 * A stored text that is sealed whole, named or not: a conversation's id, or `name` for a title.
 * Anything else in the name's place is text. What a client sends is checked with `isEnvelope`.
 */
export const SEALED_TEXT = new RegExp(
  `^(?:sealed-for:(?:name|${CONVERSATION_ID.source}):)?(?:e2e1\\.[1-9]\\d{0,3}\\.[\\w-]{59,})+$`,
)

const TITLE = 'sealed-for:name:'
// 900 characters of base64url hold the longest title a route takes: 200 characters of any script.
const SEALED_TITLE = new RegExp(`^${TITLE}e2e1\\.[1-9]\\d{0,3}\\.[\\w-]{59,900}$`)

/**
 * A conversation's title or a Bot's name, as a member's device or a computer sealed it (#7148).
 * All are sealed for one place, `name`, so one opens wherever it is quoted: a list, a card, a
 * prompt. A reader keeps it whole, as part of it opens nowhere.
 */
export const isSealedTitle = (value?: string): boolean => SEALED_TITLE.test(value ?? '')

/** Words of any length sealed as a title is, such as a question card's, which shows in lists and chats too. */
export const isSealedName = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith(TITLE) && SEALED_TEXT.test(value)

/** `title` cut to `max` characters by `cut`, unless it is sealed. */
export const cutTitle = (title: string, max: number, cut = (text: string) => text.slice(0, max)) =>
  title.length > max && !isSealedTitle(title) ? cut(title) : title

/** `text` cut to `max`, unless it holds sealed text: a cut envelope opens on no device. */
export function cutUnsealed(text: string, max: number): string {
  return text.search(ENVELOPE_RUNS) < 0 ? text.slice(0, max) : text
}

/** Where a cut at `from` keeps sealed text whole: at the next envelope after the one it would split. */
export function outsideEnvelopes(text: string, from: number): number {
  for (const { index, 0: run } of text.matchAll(ENVELOPE_RUNS)) {
    if (index >= from || from >= index + run.length) continue
    // One that names its conversation loses that name with its start, so it goes whole.
    const next = run.startsWith('e2e1.') ? run.indexOf('e2e1.', from - index) : -1

    return next < 0 ? index + run.length : index + next
  }

  return from
}

/** Whether `text` ends in an envelope. It must go out whole: no part of it opens on its own. */
export function endsSealed(text: string): boolean {
  const last = text.lastIndexOf('e2e1.')

  return last >= 0 && isEnvelope(text.slice(last))
}

export function isEnvelope(value: unknown): value is string {
  return typeof value === 'string' && ENVELOPES.test(value)
}
