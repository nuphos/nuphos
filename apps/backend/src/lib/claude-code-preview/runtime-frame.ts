import { redactSignedTokens } from './signed-token-redaction'

// Text the runtime sends in pieces; `redactStreamedUpdates` redacts it where the pieces meet.
function carriesStreamedText(frame: unknown): boolean {
  const update = (frame as { params?: { update?: { sessionUpdate?: unknown } } } | null)?.params
    ?.update

  return (
    update?.sessionUpdate === 'agent_message_chunk' ||
    update?.sessionUpdate === 'agent_thought_chunk'
  )
}

/**
 * One frame from the runtime, which relays agent and terminal output, without backend tokens.
 * Streamed text stays as sent: redacted here, a token cut off by the end of a piece would lose the
 * beginning that identifies the rest of it.
 */
export function parseRuntimeFrame(data: string): unknown {
  const safe = redactSignedTokens(data)
  const frame: unknown = JSON.parse(safe)

  return safe !== data && carriesStreamedText(frame) ? JSON.parse(data) : frame
}
