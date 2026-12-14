/**
 * The Gemini Live API messages a voice call uses (#7096), after the public API
 * reference: the setup, microphone audio and tool responses the client sends,
 * and what the server sends back, flattened into the events a call acts on.
 */

/** Microphone audio: 16-bit little-endian PCM at 16 kHz. */
export const INPUT_RATE = 16_000
/** The model's audio: 16-bit little-endian PCM at 24 kHz. */
export const OUTPUT_RATE = 24_000

export type FunctionCall = { id: string; name: string; args: Record<string, unknown> }

export type FunctionResponse = {
  id: string
  name: string
  response: Record<string, unknown>
  /** For a non-blocking function: when the model takes the result in. */
  scheduling?: 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT'
  /** For a non-blocking function: more responses to this call follow. */
  willContinue?: boolean
}

export type LiveEvent =
  | { type: 'ready' }
  /** Base64 PCM at `OUTPUT_RATE`. */
  | { type: 'audio'; data: string }
  /** The caller spoke over the model: what is still playing is dropped. */
  | { type: 'interrupted' }
  | { type: 'turnComplete' }
  | { type: 'transcript'; speaker: 'caller' | 'model'; text: string }
  | { type: 'toolCall'; calls: FunctionCall[] }
  | { type: 'toolCancel'; ids: string[] }
  /** A handle the next connection can resume the session from. */
  | { type: 'resumable'; handle: string }
  /** The server closes this connection soon. */
  | { type: 'goAway' }
  | { type: 'usage'; usage: Record<string, number> }

/**
 * The first message on a connection. The token's own setup locks everything else, so
 * the client sends only the model, which the setup must name, and where to resume.
 */
export function setupMessage(model: string, handle?: string): string {
  return JSON.stringify({ setup: { model, sessionResumption: handle ? { handle } : {} } })
}

export function audioMessage(data: string): string {
  return JSON.stringify({
    realtimeInput: { audio: { data, mimeType: `audio/pcm;rate=${String(INPUT_RATE)}` } },
  })
}

export function toolResponseMessage(responses: FunctionResponse[]): string {
  return JSON.stringify({ toolResponse: { functionResponses: responses } })
}

type Part = { inlineData?: { mimeType?: string; data?: string } }

type ServerMessage = {
  setupComplete?: unknown
  serverContent?: {
    modelTurn?: { parts?: Part[] }
    interrupted?: boolean
    turnComplete?: boolean
    inputTranscription?: { text?: string }
    outputTranscription?: { text?: string }
  }
  toolCall?: { functionCalls?: { id?: string; name?: string; args?: Record<string, unknown> }[] }
  toolCallCancellation?: { ids?: string[] }
  goAway?: unknown
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean }
  usageMetadata?: Record<string, unknown>
}

/** The events in one server frame, which the server may send as text or binary JSON. */
export function liveEvents(frame: string | ArrayBuffer): LiveEvent[] {
  let message: ServerMessage

  try {
    message = JSON.parse(
      typeof frame === 'string' ? frame : new TextDecoder().decode(frame),
    ) as ServerMessage
  } catch {
    return []
  }
  const events: LiveEvent[] = []
  const content = message.serverContent

  if (message.setupComplete) events.push({ type: 'ready' })
  if (content?.inputTranscription?.text)
    events.push({ type: 'transcript', speaker: 'caller', text: content.inputTranscription.text })
  for (const part of content?.modelTurn?.parts ?? [])
    if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm'))
      events.push({ type: 'audio', data: part.inlineData.data })
  if (content?.outputTranscription?.text)
    events.push({ type: 'transcript', speaker: 'model', text: content.outputTranscription.text })
  if (content?.interrupted) events.push({ type: 'interrupted' })
  if (content?.turnComplete) events.push({ type: 'turnComplete' })
  const calls = (message.toolCall?.functionCalls ?? []).flatMap((c) =>
    c.id && c.name ? [{ id: c.id, name: c.name, args: c.args ?? {} }] : [],
  )

  if (calls.length) events.push({ type: 'toolCall', calls })
  if (message.toolCallCancellation?.ids?.length)
    events.push({ type: 'toolCancel', ids: message.toolCallCancellation.ids })
  const update = message.sessionResumptionUpdate

  if (update?.resumable && update.newHandle)
    events.push({ type: 'resumable', handle: update.newHandle })
  if (message.goAway) events.push({ type: 'goAway' })
  if (message.usageMetadata) {
    const usage = Object.fromEntries(
      Object.entries(message.usageMetadata).filter(
        (entry): entry is [string, number] => typeof entry[1] === 'number',
      ),
    )

    if (Object.keys(usage).length) events.push({ type: 'usage', usage })
  }

  return events
}
