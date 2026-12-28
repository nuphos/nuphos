// The history preamble: what an existing conversation looked like before this
// turn, rendered as plain text for the first prompt of a freshly created inner
// session. Split out of preview-transcript.ts, which sits at the max-lines
// limit.
import { renderAttributedMessage } from '@/lib/agent/message-metadata'
import { ENVELOPE_RUNS } from '@/lib/identity/encryption'

import { backgroundWorkNotice } from './background-work'
import { steeringHistoryText } from './steering-receipt'

import type { UIMessage } from 'ai'

/**
 * One budget for the whole history preamble instead of a turn count. A turn
 * count only ever fitted the case this preamble was written for — a session
 * evicted mid-conversation, where the agent just needs to know what it was
 * doing. When the preamble is the *only* carrier (a conversation moved to
 * another agent, or a local session imported), dropping everything before the
 * last N turns silently loses the investigation. Newest turns are kept first,
 * so a long conversation still ends with the part that matters. Anything older
 * stays readable with read_conversation, so the budget only has to cover the
 * recent part: 32k characters is at most about 32k tokens even in CJK text.
 */
const HISTORY_BUDGET_CHARS = 32_000

function partText(part: unknown): string | null {
  if (!part || typeof part !== 'object') return null
  const value = part as Record<string, unknown>

  if (value.type === 'text' && typeof value.text === 'string') return value.text
  if (value.type === 'data-steering' && value.data && typeof value.data === 'object')
    return steeringHistoryText(value.data as Record<string, unknown>)
  if (typeof value.type === 'string' && value.type.startsWith('tool-')) {
    const name = value.type.slice('tool-'.length)
    const input = value.input === undefined ? '' : ` ${JSON.stringify(value.input)}`

    return `[tool ${name}${input}]`
  }
  if (value.type === 'tool' && typeof value.toolName === 'string') {
    return `[tool ${value.toolName}]`
  }

  return null
}

/** Where a cut at `from` keeps sealed text whole: at the next envelope after the one it would split. */
function outsideEnvelopes(text: string, from: number): number {
  for (const { index, 0: run } of text.matchAll(ENVELOPE_RUNS)) {
    if (index >= from || from >= index + run.length) continue
    // One that names its conversation loses that name with its start, so it goes whole.
    const next = run.startsWith('e2e1.') ? run.indexOf('e2e1.', from - index) : -1

    return next < 0 ? index + run.length : index + next
  }

  return from
}

/**
 * What an existing conversation looked like before this turn, for the first
 * prompt of a freshly created inner session — a pod replaced, a session
 * evicted, or the conversation deliberately moved to another agent: the
 * compaction summary when one exists, then as much of the conversation as
 * HISTORY_BUDGET_CHARS holds, newest first.
 */
export function previewHistoryPreamble(
  messages: UIMessage[],
  compactionSummary?: string | null,
  uncertain = false,
  inputCount = 1,
): string | null {
  const prior = messages
    .slice(0, messages.length - inputCount)
    .filter((m) => m.role === 'user' || m.role === 'assistant')

  if (prior.length === 0 && !compactionSummary) return null
  const lines: string[] = []
  let budget = HISTORY_BUDGET_CHARS
  let omitted = false

  // Newest first, then reversed: the tail is what the agent needs most, so it is
  // the part that survives a conversation too long to carry whole.
  for (let index = prior.length - 1; index >= 0; index--) {
    const message = prior[index]

    if (!message) continue
    const text = message.parts
      .map(partText)
      .filter((value): value is string => value !== null && value.trim() !== '')
      .join('\n')
    const render = (body: string) =>
      `${message.role === 'user' ? 'User' : 'Assistant'}: ${renderAttributedMessage(message.id, body, message.metadata)}`
    let line = render(text)

    // Only the newest message is ever cut, and from its start: its end is the
    // latest correction or answer, the part an agent most needs. An envelope is kept whole or
    // left out, since a computer opens only whole ones.
    if (line.length > budget && lines.length === 0)
      line = render(`…${text.slice(outsideEnvelopes(text, line.length - budget + 1))}`)
    if (line.length > budget) {
      omitted = true
      break
    }
    budget -= line.length
    lines.unshift(line)
  }

  return [
    'This conversation continues from earlier turns your session no longer holds. Treat the following as your own prior context — do not summarize it back to the user.',
    backgroundWorkNotice(uncertain),
    ...(compactionSummary ? [`Summary of earlier turns:\n${compactionSummary}`] : []),
    ...(omitted
      ? [
          'Earlier turns are omitted: they did not fit. Read them with read_conversation on this conversation when you need them.',
        ]
      : []),
    ...(lines.length > 0 ? [`Recent turns:\n${lines.join('\n\n')}`] : []),
  ].join('\n\n')
}
