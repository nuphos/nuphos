import { redactSignedTokens } from './mcp-token'

// Text the runtime sends in pieces; `redactStreamedUpdates` redacts it where the pieces meet.
function carriesStreamedText(frame: unknown): boolean {
  const update = (frame as { params?: { update?: { sessionUpdate?: unknown } } } | null)?.params
    ?.update

  return (
    update?.sessionUpdate === 'agent_message_chunk' ||
    update?.sessionUpdate === 'agent_thought_chunk'
  )
}

// A letter, digit, `_`, `-` or `.` sent as an escape, and the run after it when that ends before the
// piece does. A token there has a boundary before it only until the escape is decoded.
const AFTER_ESCAPED_LETTER = /\\u00(?:2[de]|3\d|[46][1-9a-f]|[57][\da]|5f)[^\s"\\]+(?=[\s\\])/giu

/**
 * One frame from the runtime, which relays agent and terminal output, without backend tokens.
 * Streamed text stays as sent: redacted here, a token cut off by the end of a piece would lose the
 * beginning that identifies the rest of it.
 */
export function parseRuntimeFrame(data: string): unknown {
  const safe = redactSignedTokens(data)
  const frame: unknown = JSON.parse(safe)

  if (safe === data || !carriesStreamedText(frame)) return frame

  return JSON.parse(data.replaceAll(AFTER_ESCAPED_LETTER, (run) => redactSignedTokens(run)))
}
