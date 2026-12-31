// Turns an assistant reply (Markdown) into text a system voice can read aloud.
// Pure and DOM-free so node:test covers it; the cue strings come from the
// caller so this module stays free of i18n.

import { stripMarkdown } from '../agentStopNotification.ts'

export type SpeakableCues = {
  /** Spoken in place of a fenced code block. */
  codeBlock: string
  /** Spoken in place of a table. */
  table: string
  /** Spoken in place of inline code too long to read. */
  code: string
  /** Spoken in place of a bare URL. */
  link: string
  /** Appended when the reply was cut. */
  truncated: string
}

export type SpeakableText = {
  /** Pieces to queue one utterance each, in order. */
  chunks: string[]
  /** The reply's own words, without cues, for language detection. */
  plain: string
  truncated: boolean
}

export const MAX_CHUNK_CHARS = 1000
export const MAX_TOTAL_CHARS = 5000
export const MAX_INLINE_CODE_CHARS = 40

const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/
const TABLE_ROW = /^[ \t]*\|.*\|[ \t]*$/
const TABLE_RULE_CHARS = /^[|:\- \t]+$/
const HEADING_OR_ITEM = /^[ \t]{0,3}(#{1,6}[ \t]+|[-*+][ \t]+|\d+[.)][ \t]+)/
const IMAGE = /!\[[^\]]*\]\([^)]*\)/g
const AUTOLINK = /<(?:https?|mailto):[^>\s]+>/gi
const BARE_URL = /(?<!\]\()(?<![\w/])(?:https?:\/\/|www\.)[^\s<>()[\]]+[^\s<>()[\].,;:!?'"]/gi
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g
const EMOJI =
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D|\uFE0F|\u20E3/gu
const INLINE_CODE = /`([^`\n]*)`/g
const SENTENCE_END = /[.!?。！？…:：;；]$/
const CJK_END = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u

type Block = { kind: 'text'; text: string } | { kind: 'cue'; text: string }

// A table's second line: pipes, colons and dashes only, e.g. `|---|:--:|`.
function isTableRule(line: string): boolean {
  return line.includes('--') && TABLE_RULE_CHARS.test(line)
}

// The index of the fence closing the block opened at `start`, or the last line.
function fenceEnd(lines: readonly string[], start: number, marker: string): number {
  let i = start + 1

  while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith(marker)) i += 1

  return i
}

// The index of the last row of the table starting at `start`.
function tableEnd(lines: readonly string[], start: number): number {
  let i = start

  while (i + 1 < lines.length && TABLE_ROW.test(lines[i + 1] ?? '')) i += 1

  return i
}

function speakInline(line: string, cues: SpeakableCues): string {
  let s = line.replace(IMAGE, ' ')

  s = s.replace(INLINE_CODE, (match, code: string) =>
    code.trim().length > MAX_INLINE_CODE_CHARS ? ` ${cues.code} ` : match,
  )
  s = s.replace(AUTOLINK, ` ${cues.link} `)
  s = s.replace(BARE_URL, ` ${cues.link} `)
  s = s.replace(HTML_TAG, ' ')
  s = stripMarkdown(s)
  s = s.replace(EMOJI, '')

  return s.replace(/\s+/g, ' ').trim()
}

// A heading or list item gets a full stop so the voice pauses before the next one.
function withPause(text: string): string {
  if (!text || SENTENCE_END.test(text)) return text

  return CJK_END.test(text) ? `${text}。` : `${text}.`
}

function toBlocks(markdown: string, cues: SpeakableCues): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flush = () => {
    const text = paragraph.join(' ').replace(/\s+/g, ' ').trim()

    if (text) blocks.push({ kind: 'text', text })
    paragraph = []
  }

  // Each step reads one line, or a whole code block or table, and moves past it.
  const step = (i: number, line: string): number => {
    const fence = FENCE.exec(line)

    if (fence) {
      flush()
      blocks.push({ kind: 'cue', text: cues.codeBlock })

      return fenceEnd(lines, i, fence[1]) + 1
    }
    if (TABLE_ROW.test(line) && isTableRule(lines[i + 1] ?? '')) {
      flush()
      blocks.push({ kind: 'cue', text: cues.table })

      return tableEnd(lines, i) + 1
    }
    if (!line.trim()) flush()
    else if (HEADING_OR_ITEM.test(line)) {
      flush()
      const text = withPause(speakInline(line, cues))

      if (text) blocks.push({ kind: 'text', text })
    } else {
      const text = speakInline(line, cues)

      if (text) paragraph.push(text)
    }

    return i + 1
  }
  let i = 0

  while (i < lines.length) i = step(i, lines[i] ?? '')
  flush()

  return blocks
}

// Split at sentence ends, then at spaces, so no piece exceeds `max`.
function splitLong(text: string, max: number): string[] {
  const pieces: string[] = []
  let rest = text

  while (rest.length > max) {
    const window = rest.slice(0, max)
    const sentence = Math.max(
      ...['。', '！', '？', '. ', '! ', '? '].map((m) => {
        const at = window.lastIndexOf(m)

        return at < 0 ? -1 : at + m.length
      }),
    )
    const space = window.lastIndexOf(' ')
    let cut = max

    if (sentence > max / 2) cut = sentence
    else if (space > max / 2) cut = space + 1
    pieces.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) pieces.push(rest)

  return pieces
}

/** Speakable chunks for `markdown`: Markdown marks, URLs, emoji and HTML
 *  dropped, code blocks and tables replaced by a cue, cut past the limit. */
export function toSpeakableText(markdown: string, cues: SpeakableCues): SpeakableText {
  const blocks = toBlocks(markdown, cues)
  const plain = blocks
    .filter((b) => b.kind === 'text')
    .map((b) => b.text)
    .join(' ')
  const chunks: string[] = []
  let total = 0
  let truncated = false

  for (const block of blocks) {
    const room = MAX_TOTAL_CHARS - total

    if (room <= 0) {
      truncated = true
      break
    }
    let text = block.text

    if (text.length > room) {
      text = splitLong(text, room)[0] ?? ''
      truncated = true
    }
    // Consecutive short blocks share a chunk so the voice does not pause oddly.
    const last = chunks.length - 1
    const joined = last >= 0 ? `${chunks[last]} ${text}` : ''

    if (last >= 0 && joined.length <= MAX_CHUNK_CHARS) chunks[last] = joined
    else chunks.push(...splitLong(text, MAX_CHUNK_CHARS))
    total += text.length
    if (truncated) break
  }
  if (truncated) chunks.push(cues.truncated)

  return { chunks: chunks.filter(Boolean), plain, truncated }
}
