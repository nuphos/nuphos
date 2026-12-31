import { api } from '../../api.ts'
import { openInputRequests } from '../agentInputRequests.ts'
import { runtimeStateOf, subscribeRuntimeStates } from '../agentRuntimeStates.ts'
import { runtimeTypingIn } from '../runtimeExecution.ts'

import { createAskNuphos } from './askNuphos.ts'
import { startLiveAudio } from './audioEngine.ts'
import { CHANNEL_TAIL_LIMIT, createChannelAskNuphos } from './channelAskNuphos.ts'
import { createLiveCall } from './liveCall.ts'

import type { VoiceCallGrant } from '../../types/voice-call.ts'
import type { LiveCall, LiveCallEnd, LiveCallState, OpenSocket } from './liveCall.ts'
import type { FunctionResponse, LiveEvent } from './protocol.ts'

/** One thing the caller asked the agent for during the call, and how far it got. */
export type CallRequest = {
  id: string
  text: string
  startedAt: number
  /** When `status` last changed. */
  changedAt: number
  status: 'working' | 'question' | 'done' | 'failed'
  /** The agent's open question, while `status` is `question`. */
  question?: string
}

export type LiveVoice = LiveCall & {
  /** Stops sending the microphone; the call and its lease keep running. */
  setMuted(muted: boolean): void
  /** The caller's and the model's level now, from 0 to 1. */
  levels(): { input: number; output: number }
}

function statusOf({ response }: FunctionResponse): CallRequest['status'] {
  if ('needs_input' in response) return 'question'

  return 'error' in response ? 'failed' : 'done'
}

const openWebSocket: OpenSocket = (url, on) => {
  const ws = new WebSocket(url)

  ws.binaryType = 'arraybuffer'
  ws.onopen = () => on.open()
  ws.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => on.message(data)
  // Google closes a refused call with a code (1008: rejected model or token). The URL holds the token, so only code and reason are logged.
  ws.onclose = ({ code, reason }: CloseEvent) => {
    console.warn('[live-voice] socket closed', { code, reason })
    on.close()
  }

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
  bot,
  onPost,
  onEvent,
  onState,
  onRequest,
  onGrant,
  onCharged,
}: {
  teamId: string
  sessionId: string
  /** Set for a 1:1 Bot chat: requests post to the channel and wait for the Bot's reply. */
  bot?: { botId: string; questionsSessionId?: string }
  /** Runs after a Bot-chat request is posted, so the open chat refreshes at once. */
  onPost?: () => void
  onEvent?: (event: LiveEvent) => void
  onState?: (state: LiveCallState, end?: LiveCallEnd) => void
  /** Each request as it starts and each time it moves on. */
  onRequest?: (request: CallRequest) => void
  /** Each stretch the backend grants, with the team's minutes left. */
  onGrant?: (grant: VoiceCallGrant) => void
  /** What the call cost in the end, once the backend settles it. */
  onCharged?: (seconds: number) => void
}): Promise<LiveVoice> {
  let muted = false
  const requests = new Map<string, CallRequest>()
  const track = (request: Omit<CallRequest, 'changedAt'>) => {
    const tracked = { ...request, changedAt: Date.now() }

    requests.set(request.id, tracked)
    onRequest?.(tracked)
  }
  const granted = async (grant: Promise<VoiceCallGrant>) => {
    const value = await grant

    onGrant?.(value)

    return value
  }
  // Microphone chunks arrive as events, never before `call` below is set.
  const audio = await startLiveAudio((data) => {
    if (!muted) call.sendAudio(data)
  })
  const respond = (response: FunctionResponse) => {
    const request = requests.get(response.id)
    const status = statusOf(response)

    // Asking ends the agent's turn; the question stays until the caller answers it.
    if (request && !(request.status === 'question' && status === 'done'))
      track({ ...request, status, question: question(response) })
    call.sendToolResponse([response])
  }
  const askNuphos = createBridge({ teamId, sessionId, bot, onPost }, respond)
  const call = createLiveCall({
    api: {
      start: () => granted(api.voiceCallStart(teamId, sessionId)),
      renew: (callId) => granted(api.voiceCallRenew(teamId, callId)),
      end: async (callId, usage) => {
        const { chargedSeconds } = await api.voiceCallEnd(teamId, callId, usage)

        onCharged?.(chargedSeconds)
      },
    },
    openSocket: openWebSocket,
    onEvent(event) {
      if (event.type === 'audio') audio.play(event.data)
      else if (event.type === 'interrupted') audio.interrupt()
      else if (event.type === 'toolCall') {
        for (const { id, args } of event.calls)
          if (typeof args.request === 'string')
            track({ id, text: args.request.trim(), startedAt: Date.now(), status: 'working' })
        askNuphos.ask(event.calls)
      } else if (event.type === 'toolCancel') askNuphos.cancel(event.ids)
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

  return {
    ...call,
    setMuted: (value) => {
      muted = value
    },
    levels: audio.levels,
  }
}

function createBridge(
  {
    teamId,
    sessionId,
    bot,
    onPost,
  }: {
    teamId: string
    sessionId: string
    bot?: { botId: string; questionsSessionId?: string }
    onPost?: () => void
  },
  respond: (response: FunctionResponse) => void,
) {
  if (!bot)
    return createAskNuphos(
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
      respond,
    )

  return createChannelAskNuphos(
    {
      botId: bot.botId,
      post: async (messageId, text) => {
        await api.agentPostChannelMessage(sessionId, teamId, text, messageId)
        onPost?.()
      },
      readMessages: async () =>
        (
          await api.agentGetConversation(sessionId, teamId, {
            tail: CHANNEL_TAIL_LIMIT,
            runtimeState: 'omit',
          })
        ).messages,
      onChange: (listener) => {
        void window.api.agentFollowChanges(teamId)
        const stopChanges = window.api.onAgentChanges((change) => {
          if (
            change.teamId === teamId &&
            (change.sessionId === null || change.sessionId === sessionId)
          )
            listener()
        })
        let wasTyping = runtimeTypingIn(runtimeStateOf(bot.botId), sessionId)
        const stopRuntime = subscribeRuntimeStates(() => {
          const typing = runtimeTypingIn(runtimeStateOf(bot.botId), sessionId)

          if (wasTyping && !typing) listener()
          wasTyping = typing
        })

        return () => {
          stopChanges()
          stopRuntime()
        }
      },
      isBotWorking: async () => {
        const state = runtimeStateOf(bot.botId)

        // When live runtime state is known (own Bot), trust channel-scoped typing so a turn
        // running in another chat does not stall replies here.
        if (state) return runtimeTypingIn(state, sessionId)
        const { agents } = await api.agentListChannelAgents(sessionId, teamId)

        return agents.find((a) => a.sessionId === bot.botId)?.presence?.state === 'busy'
      },
      openQuestions: async () =>
        bot.questionsSessionId
          ? openInputRequests(
              await api.agentGetConversation(bot.questionsSessionId, teamId, {
                messages: 'omit',
                runtimeState: 'omit',
              }),
            )
          : [],
      isBotOffline: async () => {
        const { agents } = await api.agentListChannelAgents(sessionId, teamId)

        return agents.find((a) => a.sessionId === bot.botId)?.presence?.state === 'offline'
      },
    },
    respond,
  )
}

function question({ response }: FunctionResponse) {
  return typeof response.needs_input === 'string' ? response.needs_input : undefined
}
