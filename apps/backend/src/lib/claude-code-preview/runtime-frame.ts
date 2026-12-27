import { mapStrings } from '@/lib/secrets/scan-value'

import { logRedactionFailure, UnreadableRuntimeData } from './redaction-failure'
import { HEADER_START, redactLastTokens, redactSignedTokens } from './signed-token-redaction'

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

function isJson(data: string): boolean {
  try {
    JSON.parse(data)

    return true
  } catch {
    return false
  }
}

/** Not JSON is expected when it came like that, and a failure when redaction left it like that. */
function parseRedacted(safe: string, data: string): unknown {
  try {
    return JSON.parse(safe)
  } catch (error) {
    throw isJson(data) ? error : new UnreadableRuntimeData('Runtime frame is not JSON')
  }
}

/**
 * One frame from the runtime, which relays agent and terminal output, without backend tokens.
 * Streamed text stays as sent: redacted here, a token cut off by the end of a piece would lose the
 * beginning that identifies the rest of it. Its other fields are redacted like any other, also
 * where the output of a command that still runs ends partway into a token.
 */
export function parseRuntimeFrame(data: string): unknown {
  const safe = redactSignedTokens(data)
  const parsed = parseRedacted(safe, data)
  const frame = safe.includes(HEADER_START) ? mapStrings(parsed, redactLastTokens) : parsed

  if ((safe === data && frame === parsed) || !carriesStreamedText(frame)) return frame
  const sent: unknown = JSON.parse(data)

  if (carriesStreamedText(sent)) frame.params.update.content.text = sent.params.update.content.text

  return frame
}

/** One frame from the runtime, or null when it cannot be read or checked. */
export function readRuntimeFrame(data: string): unknown {
  try {
    return parseRuntimeFrame(data)
  } catch (error) {
    logRedactionFailure(error)

    return null
  }
}
