import { stripMarkdown } from '../../lib/agentStopNotification.ts'

/** A mention this far in still shows on the first of the row's two lines. */
const LEAD = 60

/**
 * A message's words around where it @mentions one of `names`, split there so the mention
 * can stand out. A mention far into a long message starts the excerpt at its own sentence.
 */
export function mentionExcerpt(text: string, names: (string | undefined)[]) {
  const words = stripMarkdown(text)
  const lower = words.toLowerCase()
  const found = names
    .flatMap((name) => (name ? [`@${name.toLowerCase()}`] : []))
    // "@Jordan" is not the mention in "@Jordana".
    .map((mention) => {
      let at = lower.indexOf(mention)

      while (at >= 0 && /^[\p{L}\p{N}_]/u.test(lower.slice(at + mention.length)))
        at = lower.indexOf(mention, at + 1)

      return { at, length: mention.length }
    })
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at || b.length - a.length)[0]

  if (!found) return { before: words, mention: '', after: '' }
  const { at, length } = found
  const start = excerptStart(words, at)

  return {
    before: (start > 0 ? '…' : '') + words.slice(start, at),
    mention: words.slice(at, at + length),
    after: words.slice(at + length),
  }
}

/** The start of the sentence the word at `at` is in, or of a word near it when that is far back. */
export function excerptStart(words: string, at: number): number {
  if (at <= LEAD) return 0
  const lead = words.slice(0, at)
  const sentence = [...lead.matchAll(/[.!?]\s+|[。！？]\s*/g)].at(-1)
  const start = sentence ? sentence.index + sentence[0].length : 0

  if (at - start <= LEAD) return start
  const space = lead.indexOf(' ', at - LEAD)

  // Text written without spaces is cut anywhere.
  return space < 0 ? at - LEAD : space + 1
}
