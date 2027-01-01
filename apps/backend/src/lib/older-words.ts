// The words a team's records hold that its apps seal (nuphos/nuphos#7151), in the order the
// records hold them, so copies sealed one by one can take their places.

import { SEALED_TEXT } from '@/lib/identity/encryption'
import { answered, knownSealedParts, record, sealPart } from '@/lib/sealed-transcript-parts'

import type { AgentConversation, AgentMessage } from '@/lib/agent/db/shared'
import type { Fields, Seal } from '@/lib/sealed-transcript-parts'

/** A record's own fields, as walked by `seal`, which gets every text in them. */
type Walk = (seal: Seal) => unknown

export const conversationWords =
  ({ title, firstMessage, instructions, compactionSummary }: Partial<AgentConversation>): Walk =>
  (seal) =>
    answered({ title, firstMessage, instructions, compactionSummary }, seal)

/** A to-do's, a reminder's or a report's words. */
export const listedWords =
  (words: Fields): Walk =>
  (seal) =>
    answered(words, seal)

/** What a message shows of another. Who wrote that one stays, as the server tells people by it. */
function quotedWords(metadata: unknown, seal: Seal) {
  const { replyTo, askedCard, answeredCard, channelPost } = record(metadata) ?? {}

  return answered(
    [
      record(replyTo)?.text,
      record(askedCard)?.question,
      record(answeredCard)?.body,
      record(answeredCard)?.options,
      record(channelPost)?.text,
    ],
    seal,
  )
}

/** What of `value` its sealed form leaves out. */
const leftOut = (value: Fields, sealed: Fields | undefined) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => !Object.hasOwn(sealed ?? {}, name)))

/** A part sealed as a new one is, and every text in the fields a new one leaves out. */
function partWords(part: Fields, seal: Seal) {
  const [sealed] = knownSealedParts([part]) as [Fields | undefined]
  const steer = part.type === 'data-steering' ? record(part.data) : undefined
  const approval = record(part.approval)
  const { type: _type, approval: _approval, ...others } = leftOut(part, sealed)

  return [
    sealed && sealPart(sealed, seal),
    answered(others, seal),
    answered(steer?.upload, seal),
    quotedWords(steer?.metadata, seal),
    approval && answered(leftOut(approval, record(sealed?.approval)), seal),
  ]
}

export const messageWords =
  ({ parts, metadata }: Pick<AgentMessage, 'parts' | 'metadata'>): Walk =>
  (seal) => [parts.map((part) => partWords(part as Fields, seal)), quotedWords(metadata, seal)]

/** The texts `walk` finds that are not sealed yet, in its order. */
export function unsealed(walk: Walk): string[] {
  const words: string[] = []

  walk((text) => {
    if (!SEALED_TEXT.test(text)) words.push(text)

    return text
  })

  return words
}
