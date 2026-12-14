import { api } from '../../api.ts'

import { startLiveAudio } from './audioEngine.ts'
import { createLiveCall } from './liveCall.ts'

import type { LiveCall, LiveCallEnd, LiveCallState, OpenSocket } from './liveCall.ts'
import type { LiveEvent } from './protocol.ts'

const openWebSocket: OpenSocket = (url, on) => {
  const ws = new WebSocket(url)

  ws.binaryType = 'arraybuffer'
  ws.onopen = () => on.open()
  ws.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => on.message(data)
  ws.onclose = () => on.close()

  return ws
}

/**
 * A live voice call with the conversation `sessionId`: the microphone goes to the
 * model and its voice to the speakers. The microphone opens first, as the Live API
 * asks, so a refused permission never starts a call. Rejects when it is refused.
 */
export async function startLiveVoice({
  teamId,
  sessionId,
  onEvent,
  onState,
}: {
  teamId: string
  sessionId: string
  onEvent?: (event: LiveEvent) => void
  onState?: (state: LiveCallState, end?: LiveCallEnd) => void
}): Promise<LiveCall> {
  // Microphone chunks arrive as events, never before `call` below is set.
  const audio = await startLiveAudio((data) => call.sendAudio(data))
  const call = createLiveCall({
    api: {
      start: () => api.voiceCallStart(teamId, sessionId),
      renew: (callId) => api.voiceCallRenew(teamId, callId),
      end: (callId, usage) => api.voiceCallEnd(teamId, callId, usage),
    },
    openSocket: openWebSocket,
    onEvent(event) {
      if (event.type === 'audio') audio.play(event.data)
      else if (event.type === 'interrupted') audio.interrupt()
      onEvent?.(event)
    },
    onState(state, end) {
      if (state === 'ended') audio.close()
      onState?.(state, end)
    },
  })

  return call
}
