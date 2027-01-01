// What a turn's agent is told (nuphos/nuphos#7150), opened on this computer: the prompt's text,
// and who the agent is when it is a Bot, which its session's settings say too.

import {
  NAME,
  SEALED,
  UNREADABLE,
  envelopes,
  holdsName,
  keyIn,
  newestVersion,
  openPost,
  openRuns,
} from './envelope.ts'
import { openOne } from './turn-seal.ts'

import type { Bound, Keys } from './turns.ts'

/** The block the backend puts a Bot's name and instructions in (`renderBot`). */
const IDENTITY = /(<nuphos_bot_identity>[\s\S]*?<\/nuphos_bot_identity>)/

/**
 * `text` with the Bot's name and instructions in words, written as the backend writes plain ones:
 * the name inside its quotes, the instructions as they are, and neither ends the block. `rest`
 * gives every other part of it.
 */
function openIdentity(
  text: string,
  keys: Map<number, Buffer>,
  teamId: string,
  rest = (part: string) => part,
) {
  const openBlock = (block: string) =>
    openRuns(
      block,
      (run, chatId, inString) => {
        if (chatId !== NAME) return chatId ? `sealed-for:${chatId}:${run}` : run
        const text = openPost(keys, teamId, NAME, run)

        // The agent can work without its name, but not without its instructions.
        if (!inString && text === UNREADABLE)
          throw new Error('The Bot’s instructions could not be opened on this computer.')
        const plain = text.replace(/<(\/?\s*nuphos_)/giu, '&lt;$1')

        return inString ? JSON.stringify(plain).slice(1, -1) : plain
      },
      false,
    )

  return text
    .split(IDENTITY)
    .map((part, index) => (index % 2 ? openBlock(part) : rest(part)))
    .join('')
}

/** A session's settings with who its agent is in words, where they say it sealed. */
export async function openSettings(meta: unknown, keys: Keys, teamId?: string) {
  const text = JSON.stringify(meta ?? null)

  if (!teamId || !IDENTITY.test(text) || !holdsName(text)) return meta
  const held = await keys(teamId, newestVersion(text))

  return JSON.parse(text, (_key, value: unknown) =>
    typeof value === 'string' ? openIdentity(value, held, teamId) : value,
  ) as unknown
}

/**
 * Every envelope in the prompt's text blocks opened for `bound`'s conversation; throws otherwise.
 * `sealed` gets each opened block's text as it came, so its echo can go back sealed the same way.
 */
export function opened(
  prompt: unknown,
  bound: Bound,
  keys: Map<number, Buffer>,
  sealed?: Map<string, string>,
) {
  if (!Array.isArray(prompt)) return prompt
  const key = keyIn(keys)
  const openText = (part: string) =>
    openRuns(part, (run, chatId, quoted) => {
      if (chatId) return openPost(keys, bound.teamId, chatId, run)
      const plain = envelopes(run)
        .map((one) => openOne(key, bound, one))
        .join('')

      // What an earlier tool call was given stands in the prompt as JSON.
      return quoted ? JSON.stringify(plain).slice(1, -1) : plain
    })

  return prompt.map((block: unknown) => {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown }

    if (type !== 'text' || typeof text !== 'string') return block
    const open = openIdentity(text, keys, bound.teamId, openText)

    sealed?.set(open, text)

    return { ...(block as object), text: open }
  })
}

export const hasEnvelope = (prompt: unknown) =>
  Array.isArray(prompt) &&
  prompt.some((block: unknown) => {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown }

    return type === 'text' && typeof text === 'string' && new RegExp(SEALED.source).test(text)
  })
