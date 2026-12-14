import { parseAtlasError } from '../../api/errors.ts'

import { audioMessage, liveEvents, setupMessage, toolResponseMessage } from './protocol.ts'

import type { VoiceCallGrant } from '../../types/voice-call.ts'
import type { FunctionResponse, LiveEvent } from './protocol.ts'

/**
 * One live voice call (#7096): the backend grants it in stretches of a few minutes,
 * each with its own Gemini Live token, and the call reconnects for each stretch,
 * resuming the same Live session from the latest handle the server gave. It also
 * reconnects when the server announces it is closing or the connection drops.
 */

/** What the call needs from the backend, the IPC routes in production. */
export type VoiceCallApi = {
  start(): Promise<VoiceCallGrant>
  renew(callId: string): Promise<VoiceCallGrant>
  end(callId: string, usage?: Record<string, number>): Promise<unknown>
}

/** The part of a WebSocket the call uses. */
export type LiveSocket = { send(data: string): void; close(code?: number): void }

/** Opens a socket to `url` that reports to `on`, a WebSocket in production. */
export type OpenSocket = (
  url: string,
  on: { open(): void; message(data: string | ArrayBuffer): void; close(): void },
) => LiveSocket

export type LiveCallState = 'connecting' | 'live' | 'reconnecting' | 'ended'

/**
 * Why a call ended: hung up, the team's minutes ran out, the call reached its longest
 * length, or something failed (`error` holds what, for `toast.apiError`).
 */
export type LiveCallEnd = { reason: 'hangup' | 'minutes' | 'limit' | 'failed'; error?: unknown }

/** Renew this long before the stretch ends, so the next connection is up in time. */
export const RENEW_LEAD_MS = 20_000

/** Connections that may drop in a row before the call gives up. */
const MAX_DROPS = 2

export function liveSocketUrl(grant: VoiceCallGrant): string {
  return `${grant.websocketUrl}?access_token=${encodeURIComponent(grant.token)}`
}

function endOf(error: unknown): LiveCallEnd {
  const { code } = parseAtlasError(error)

  if (code === 'voice_minutes_exhausted') return { reason: 'minutes', error }
  if (code === 'voice_call_too_long') return { reason: 'limit', error }

  return { reason: 'failed', error }
}

export function createLiveCall({
  api,
  openSocket,
  onEvent,
  onState,
}: {
  api: VoiceCallApi
  openSocket: OpenSocket
  onEvent?: (event: LiveEvent) => void
  onState?: (state: LiveCallState, end?: LiveCallEnd) => void
}) {
  let state: LiveCallState = 'connecting'
  let grant: VoiceCallGrant | undefined
  let socket: LiveSocket | undefined
  let handle: string | undefined
  let renewal: ReturnType<typeof setTimeout> | undefined
  let drops = 0
  let renewing = false
  let ended = false
  // Tool results that came in while the call was between connections.
  const outbox: string[] = []
  const usage: Record<string, number> = {}

  const enter = (next: LiveCallState, end?: LiveCallEnd) => {
    state = next
    onState?.(next, end)
  }

  const endOnServer = () => {
    if (ended || !grant) return
    ended = true
    api.end(grant.callId, Object.keys(usage).length ? usage : undefined).catch(() => {
      // The unused time stays charged until the call's lease runs out.
    })
  }

  const finish = (end: LiveCallEnd) => {
    if (state === 'ended') return
    clearTimeout(renewal)
    const open = socket

    socket = undefined
    open?.close(1000)
    enter('ended', end)
    endOnServer()
  }

  const handleEvent = (event: LiveEvent) => {
    if (event.type === 'ready') {
      drops = 0
      enter('live')
      for (const message of outbox.splice(0)) socket?.send(message)
    } else if (event.type === 'resumable') handle = event.handle
    else if (event.type === 'goAway') reconnect()
    else if (event.type === 'usage')
      for (const [key, value] of Object.entries(event.usage)) usage[key] = (usage[key] ?? 0) + value
    onEvent?.(event)
  }

  const connect = (next: VoiceCallGrant) => {
    grant = next
    const ws: LiveSocket = openSocket(liveSocketUrl(next), {
      open: () => ws.send(setupMessage(next.model, handle)),
      message: (data) => {
        if (ws === socket) for (const event of liveEvents(data)) handleEvent(event)
      },
      close: () => {
        if (ws !== socket) return
        socket = undefined
        if (++drops > MAX_DROPS) finish({ reason: 'failed' })
        else reconnect()
      },
    })

    socket = ws
    clearTimeout(renewal)
    renewal = setTimeout(reconnect, Date.parse(next.expiresAt) - RENEW_LEAD_MS - Date.now())
  }

  // A new token, then a new connection that resumes the session. The old one closes
  // first: the server refuses a second connection on the same handle.
  function reconnect() {
    if (state === 'ended' || renewing || !grant) return
    renewing = true
    if (state !== 'reconnecting') enter('reconnecting')
    const old = socket

    socket = undefined
    old?.close(1000)
    api.renew(grant.callId).then(
      (next) => {
        renewing = false
        if (state !== 'ended') connect(next)
      },
      (error: unknown) => finish(endOf(error)),
    )
  }

  api.start().then(
    (first) => {
      grant = first
      if (state === 'ended') endOnServer()
      else connect(first)
    },
    (error: unknown) => finish(endOf(error)),
  )

  return {
    state: () => state,
    /** Base64 PCM at `INPUT_RATE`; dropped between connections. */
    sendAudio(data: string) {
      if (state === 'live') socket?.send(audioMessage(data))
    },
    sendToolResponse(responses: FunctionResponse[]) {
      const message = toolResponseMessage(responses)

      if (state === 'live' && socket) socket.send(message)
      else if (state !== 'ended') outbox.push(message)
    },
    hangUp: () => finish({ reason: 'hangup' }),
  }
}

export type LiveCall = ReturnType<typeof createLiveCall>
