import { useSyncExternalStore } from 'react'

import { appendLevel } from '../../components/agent/panel/voiceDictation.ts'
import { refreshChannel } from '../../components/channels/useChannel.ts'
import { queryClient } from '../query/client.ts'
import { queryKeys } from '../query/keys.ts'

import { startLiveVoice } from './startLiveVoice.ts'

import type { ChannelFace } from '../../api/agent-types.ts'
import type { CallRequest, LiveVoice } from './startLiveVoice.ts'
import type { LiveCallEnd } from './liveCall.ts'

/**
 * The window's one live voice call (#7096), for the call bar, the header pill and the
 * sidebar. It outlives navigation, and ends when the window closes or hides to the tray.
 */

/** How often the waveform takes a level, as the dictation waveform does. */
const METER_MS = 60
/** A level above this on the model's side means it is talking. */
const SPEAKING_LEVEL = 0.1
/** A shorter gap between connections passes unremarked. */
const QUIET_RECONNECT_MS = 2_000
/** How long a call that was hung up stays on the bar. */
const ENDED_SHOWN_MS = 8_000
/** What `getUserMedia` rejects with when the microphone is missing, refused or busy. */
const MIC_ERRORS = new Set<unknown>(['NotAllowedError', 'NotFoundError', 'NotReadableError'])

export type CallEnd = {
  /** `microphone`: the call never started, for want of a microphone or its permission. */
  reason: LiveCallEnd['reason'] | 'microphone'
  error?: unknown
  at: number
  /** What the call cost, once the backend settled it. */
  chargedSeconds?: number
}

/** Set when the call is in a 1:1 Bot chat; absent for a Task call. */
export type CallBot = {
  botId: string
  /** The Bot session whose open questions appear in this chat (owner's 1:1 chat only). */
  questionsSessionId?: string
  /** The Bot's face for the call bar. */
  face?: ChannelFace
}

export type CallSnapshot = {
  teamId: string
  sessionId: string
  /** Whom the call is with: the conversation's name. */
  name: string
  /** Present for a 1:1 Bot chat; absent for a Task. */
  bot?: CallBot
  phase: 'connecting' | 'live' | 'reconnecting' | 'ended'
  /** When the call first went live; its timer counts from here. */
  liveAt?: number
  muted: boolean
  /** The model is talking. */
  speaking: boolean
  /** Recent levels of whoever is talking, newest last. */
  levels: number[]
  requests: CallRequest[]
  /** The team's minutes left this month as of `at`; null when unlimited. */
  remaining: { seconds: number; at: number } | null
  /** Message ids already in the chat when the call opened; newer ones wait until it ends. */
  baselineMessageIds?: ReadonlySet<string>
  /** Message ids typed manually during the call; these stay visible without expanding voice text. */
  typedMessageIds?: ReadonlySet<string>
  end?: CallEnd
}

let snapshot: CallSnapshot | null = null
let current: { voice?: LiveVoice; meter?: ReturnType<typeof setInterval> } | null = null
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: CallSnapshot | null) {
  snapshot = next
  for (const listener of listeners) listener()
}

function update(of: object, change: Partial<CallSnapshot>) {
  if (current === of && snapshot) set({ ...snapshot, ...change })
}

let closing: (() => void) | undefined

/** The window's call, or null; ended calls stay until dismissed. */
export function useLiveCall(): CallSnapshot | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)

      return () => listeners.delete(listener)
    },
    () => snapshot,
  )
}

/** The call is connecting or open. */
export function callIsOpen(call: CallSnapshot | null): call is CallSnapshot {
  return call !== null && call.phase !== 'ended'
}

function finish(of: object, end: CallEnd) {
  if (current !== of || snapshot?.phase === 'ended') return
  clearInterval(current.meter)
  clearTimeout(timer)
  update(of, { phase: 'ended', speaking: false, levels: [], end })
  if (end.reason === 'hangup') timer = setTimeout(() => dismissCall(), ENDED_SHOWN_MS)
}

/** Calls the conversation `sessionId`, ending the window's call first if one is open. */
export async function startCall({
  teamId,
  sessionId,
  name,
  bot,
}: {
  teamId: string
  sessionId: string
  name: string
  bot?: CallBot
}) {
  hangUpCall()
  clearTimeout(timer)
  // The call outlives navigation, not the window.
  closing ??= window.api.onWindowClosing(hangUpCall)
  const call: NonNullable<typeof current> = {}

  current = call
  set({
    teamId,
    sessionId,
    name,
    ...(bot ? { bot } : {}),
    phase: 'connecting',
    muted: false,
    speaking: false,
    levels: [],
    requests: [],
    remaining: null,
  })
  try {
    call.voice = await startLiveVoice({
      teamId,
      sessionId,
      ...(bot ? { bot, onPost: () => void refreshChannel(queryClient, teamId, sessionId) } : {}),
      onState(state, end) {
        // A replaced call's late news would clear the next call's timers.
        if (current !== call) return
        clearTimeout(timer)
        if (state === 'ended') finish(call, { ...(end ?? { reason: 'hangup' }), at: Date.now() })
        else if (state === 'live')
          update(call, { phase: 'live', liveAt: snapshot?.liveAt ?? Date.now() })
        else if (state === 'reconnecting')
          timer = setTimeout(() => update(call, { phase: 'reconnecting' }), QUIET_RECONNECT_MS)
      },
      onRequest(request) {
        if (current !== call || !snapshot) return
        const others = snapshot.requests.filter((r) => r.id !== request.id)

        update(call, { requests: [...others, request] })
      },
      onGrant({ remainingSeconds, expiresAt }) {
        update(call, {
          remaining:
            remainingSeconds === null
              ? null
              : {
                  seconds: remainingSeconds + (Date.parse(expiresAt) - Date.now()) / 1000,
                  at: Date.now(),
                },
        })
      },
      onCharged(chargedSeconds) {
        if (current === call && snapshot?.end)
          update(call, { end: { ...snapshot.end, chargedSeconds } })
        void queryClient.invalidateQueries({ queryKey: queryKeys.voiceUsage(teamId) })
      },
    })
  } catch (error) {
    const name = (error as { name?: unknown } | undefined)?.name

    finish(call, { reason: MIC_ERRORS.has(name) ? 'microphone' : 'failed', error, at: Date.now() })

    return
  }
  // Hung up, or replaced, while the microphone was opening.
  if (current !== call || snapshot?.phase === 'ended') {
    call.voice.hangUp()

    return
  }
  call.meter = setInterval(() => {
    if (!snapshot || !call.voice || snapshot.phase === 'ended') return
    const { input, output } = call.voice.levels()
    const speaking = output > SPEAKING_LEVEL
    const level = speaking ? output : snapshot.muted ? 0 : input

    update(call, { speaking, levels: appendLevel(snapshot.levels, level) })
  }, METER_MS)
}

export function hangUpCall() {
  const call = current

  if (!call || !callIsOpen(snapshot)) return
  if (call.voice) call.voice.hangUp()
  else finish(call, { reason: 'hangup', at: Date.now() })
}

export function setCallMuted(muted: boolean) {
  current?.voice?.setMuted(muted)
  if (current) update(current, { muted })
}

/** Records the message ids already shown before this open call started (once per call). */
export function captureCallBaseline(sessionId: string, messageIds: readonly string[]) {
  if (!current || !callIsOpen(snapshot) || snapshot.sessionId !== sessionId) return
  if (snapshot.baselineMessageIds !== undefined) return
  update(current, { baselineMessageIds: new Set(messageIds) })
}

/** Keeps a message typed in the chat visible while a live voice call is open. */
export function keepCallMessageVisible(sessionId: string, messageId: string) {
  if (!current || !callIsOpen(snapshot) || snapshot.sessionId !== sessionId) return
  if (snapshot.typedMessageIds?.has(messageId)) return
  update(current, {
    typedMessageIds: new Set([...(snapshot.typedMessageIds ?? []), messageId]),
  })
}

/** Takes an ended call off the bar. */
export function dismissCall() {
  if (snapshot?.phase !== 'ended') return
  clearTimeout(timer)
  current = null
  set(null)
}
