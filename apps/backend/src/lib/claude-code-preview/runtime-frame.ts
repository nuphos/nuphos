import { redactSignedTokens } from './signed-token-redaction'

type StreamedText = {
  params: { update: { content: { text: string } } }
}

// Text the runtime sends in pieces; `redactStreamedUpdates` redacts it where the pieces meet.
function carriesStreamedText(frame: unknown): frame is StreamedText {
  const update = (
    frame as {
      params?: { update?: { sessionUpdate?: unknown; content?: { text?: unknown } } }
    } | null
  )?.params?.update

  return (
    (update?.sessionUpdate === 'agent_message_chunk' ||
      update?.sessionUpdate === 'agent_thought_chunk') &&
    typeof update.content?.text === 'string'
  )
}

/**
 * One frame from the runtime, which relays agent and terminal output, without backend tokens.
 * Streamed text stays as sent: redacted here, a token cut off by the end of a piece would lose the
 * beginning that identifies the rest of it. Its other fields are redacted like any other.
 */
export function parseRuntimeFrame(data: string): unknown {
  const safe = redactSignedTokens(data)
  const frame: unknown = JSON.parse(safe)

  if (safe === data || !carriesStreamedText(frame)) return frame
  const sent: unknown = JSON.parse(data)

  if (carriesStreamedText(sent)) frame.params.update.content.text = sent.params.update.content.text

  return frame
}
