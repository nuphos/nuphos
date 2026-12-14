import { api } from '../../api.ts'
import { openInputRequests } from '../agentInputRequests.ts'

import { createAskNuphos } from './askNuphos.ts'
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
 * model and its voice to the speakers, and what the caller asks of the agent goes
 * to the conversation as their message. The microphone opens first, as the Live API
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
  const askNuphos = createAskNuphos(
    {
      start: (streamId, text) =>
        window.api.agentStart({
          streamId,
          sessionId,
          teamId,
          messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
        }),
      onEvent: (listener) =>
        window.api.onAgentEvent(({ streamId, event }) => listener(streamId, event)),
      openQuestions: async () =>
        openInputRequests(
          await api.agentGetConversation(sessionId, teamId, {
            messages: 'omit',
            runtimeState: 'omit',
          }),
        ),
    },
    (response) => call.sendToolResponse([response]),
  )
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
      else if (event.type === 'toolCall') askNuphos.ask(event.calls)
      else if (event.type === 'toolCancel') askNuphos.cancel(event.ids)
      onEvent?.(event)
    },
    onState(state, end) {
      if (state === 'ended') {
        audio.close()
        askNuphos.close()
      }
      onState?.(state, end)
    },
  })

  return call
}
