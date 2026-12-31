import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import {
  dictationText,
  recordingFilename,
  VOICE_PROMPT,
} from '../../components/agent/panel/voiceDictation'
import {
  isSubscriptionRequired,
  markVoiceUnsubscribed,
  planAllowsVoice,
} from '../../components/agent/panel/voiceSubscription'
import { loadSidebarChats } from '../../components/sidebar/load-sidebar-chats'
import { askableBots } from '../../dashboards/askBot'
import { locale } from '../../i18n'
import { isBotRow } from '../../lib/agentAvatarChoices'

import { pointTarget, sentInto } from './pointTarget'
import { usePointRecorder } from './usePointRecorder'

import type { PointAsk } from '../../api/app-types'
import type { AskableBot } from '../../dashboards/askBot'
import type { AtlasTeam } from '../../types/team'
import type { SentInto } from './pointTarget'

// One Point and Ask question, from main's 'ask' to Sent: who it goes to, the recording and its
// transcript, or why it is typed instead. Main (point-and-ask.ts) owns the picture and the keys
// taken from other apps; this owns the steps between.

export type PointStage =
  | { kind: 'starting' }
  | { kind: 'screen' }
  | { kind: 'restart' }
  | { kind: 'capture' }
  | { kind: 'offline' }
  | { kind: 'signed-out' }
  | { kind: 'no-team' }
  | { kind: 'recording' }
  | { kind: 'transcribing' }
  | { kind: 'transcribe-failed'; audio: Blob; again: boolean }
  | { kind: 'typing'; reason: 'subscription' | 'microphone' | 'unavailable' | null }
  | { kind: 'confirm' }
  /** `into` is the task or Bot it went to (title '' when unknown), or null for a new task. */
  | { kind: 'sent'; into: SentInto | null }

const microphoneRefused = (cause: unknown) => {
  const name = (cause as { name?: unknown } | null)?.name

  return name === 'NotAllowedError' || name === 'SecurityError'
}

/** While recording, Return stops it; while Screen Recording is asked for, the card goes once on. */
function useStageKeys(
  kind: PointStage['kind'],
  handlers: { current: { close: () => void; stop: (keep: boolean) => void } },
) {
  // Return stops the recording too, once the card has the keyboard.
  const recording = kind === 'recording'

  useEffect(() => {
    if (!recording) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Enter') handlers.current.stop(true)
    }

    window.addEventListener('keydown', onKey)

    return () => window.removeEventListener('keydown', onKey)
  }, [recording, handlers])

  // Screen Recording: the card goes once it is on (macOS may want a restart first).
  const askingScreen = kind === 'screen' || kind === 'restart'

  useEffect(() => {
    if (!askingScreen) return
    const id = setInterval(() => {
      api
        .appMacPermissions()
        .then((granted) => {
          if (granted?.screen) handlers.current.close()
        })
        .catch(() => {
          // Read again next time.
        })
    }, 1000)

    return () => clearInterval(id)
  }, [askingScreen, handlers])
}

/** The Bots in the viewer's Bots list, offered as where the question can go; none on failure. */
async function listBots(teamId: string, isLive: () => boolean): Promise<AskableBot[]> {
  const rows = await loadSidebarChats(
    (options) => api.agentListConversations(teamId, options),
    isLive,
  ).catch(() => null)

  return askableBots(
    (rows ?? []).filter((row) => !row.archivedAt),
    (row) => isBotRow(row),
  )
}

export function usePointQuestion() {
  const [ask, setAsk] = useState<PointAsk | null>(null)
  const [team, setTeam] = useState<AtlasTeam | null>(null)
  /** The task open in Nuphos: null when none, '' until its title is read. */
  const [task, setTask] = useState<string | null>(null)
  const [stage, setStage] = useState<PointStage>({ kind: 'starting' })
  const [question, setQuestion] = useState('')
  /** The Bots the question can go to; null until listed. */
  const [bots, setBots] = useState<AskableBot[] | null>(null)
  /** Where the question goes: `new`, `current` or a Bot's id, as chosen or last sent. */
  const [picked, setTarget] = useState('new')
  const target = pointTarget(picked, task !== null, bots)
  /** The question on screen; 0 once it ends, so late replies for it are dropped. */
  const live = useRef(0)
  const recorder = usePointRecorder()

  function close() {
    live.current = 0
    recorder.stop(false)
    setAsk(null)
    void window.api.pointHudClose()
  }

  async function transcribe(teamId: string, id: number, audio: Blob, again: boolean) {
    setStage({ kind: 'transcribing' })
    try {
      const reply = await api.voiceTranscribe(
        teamId,
        {
          filename: recordingFilename(audio.type),
          bytes: new Uint8Array(await audio.arrayBuffer()),
          contentType: audio.type,
        },
        VOICE_PROMPT,
      )
      const text = (await dictationText(reply, locale)).trim()

      if (live.current !== id) return
      setQuestion(text)
      setStage(text ? { kind: 'confirm' } : { kind: 'typing', reason: null })
    } catch (err) {
      if (live.current !== id) return
      if (isSubscriptionRequired(err)) {
        markVoiceUnsubscribed(teamId)
        setStage({ kind: 'typing', reason: 'subscription' })
      } else if (parseAtlasError(err).code === 'voice_unavailable') {
        setStage({ kind: 'typing', reason: 'unavailable' })
      } else {
        setStage({ kind: 'transcribe-failed', audio, again })
      }
    }
  }

  async function listen(teamId: string, id: number) {
    setStage({ kind: 'recording' })
    let audio: Blob | null

    try {
      audio = await recorder.record()
    } catch (cause) {
      if (live.current === id) {
        setStage({
          kind: 'typing',
          reason: microphoneRefused(cause) ? 'microphone' : 'unavailable',
        })
      }

      return
    }
    if (live.current !== id) return
    if (audio) await transcribe(teamId, id, audio, false)
    // Stopped before anything was recorded.
    else setStage({ kind: 'typing', reason: null })
  }

  /** The task open in Nuphos, offered as where the question can go. */
  function readTask(next: PointAsk, teamId: string) {
    if (!next.sessionId || teamId !== next.teamId) return
    setTask('')
    api
      .agentGetConversation(next.sessionId, teamId, { messages: 'omit', runtimeState: 'omit' })
      .then((conversation) => {
        if (live.current === next.id) setTask(conversation.title)
      })
      .catch(() => {
        // Offered unnamed.
      })
  }

  /** Who the question goes to, then the recording, or why it is typed instead. */
  async function start(next: PointAsk) {
    const isLive = () => live.current === next.id

    setStage({ kind: 'starting' })
    const auth = await api.authStatus().catch(() => null)

    if (!isLive()) return
    if (!auth) return setStage({ kind: 'offline' })
    if (!auth.loggedIn) return setStage({ kind: 'signed-out' })
    const teams = await api.atlasListTeams().catch(() => null)

    if (!isLive()) return
    if (!teams) return setStage({ kind: 'offline' })
    const chosen = teams.find((item) => item.id === next.teamId) ?? teams.at(0)

    if (!chosen) return setStage({ kind: 'no-team' })
    setTeam(chosen)
    readTask(next, chosen.id)
    void listBots(chosen.id, isLive).then((listed) => {
      if (isLive()) setBots(listed)
    })
    const voice = await planAllowsVoice(chosen.id)

    if (!isLive()) return
    if (voice) await listen(chosen.id, next.id)
    else setStage({ kind: 'typing', reason: 'subscription' })
  }

  async function begin() {
    const next = await window.api.pointHudAsk()

    // Already on screen: main told the page before it loaded.
    if (!next || next.id === live.current) return
    recorder.stop(false)
    live.current = next.id
    setAsk(next)
    setTeam(null)
    setTask(null)
    setQuestion('')
    setBots(null)
    setTarget(next.target)
    if (next.error === 'no-screen-access') setStage({ kind: 'screen' })
    else if (next.error) setStage({ kind: 'capture' })
    else await start(next)
  }

  async function send() {
    if (!ask || !team || !question.trim()) return
    if (!(await window.api.pointHudSend(question, team.id, target))) return
    live.current = 0
    setStage({ kind: 'sent', into: sentInto(target, task, bots) })
  }

  // Main's keys: a new question, Escape, and the shortcut again, which stops the recording.
  const handlers = useRef({ begin, close, stop: recorder.stop })

  useEffect(() => {
    handlers.current = { begin, close, stop: recorder.stop }
  })
  useEffect(() => {
    void handlers.current.begin()

    return window.api.onPointHud((event) => {
      if (event === 'ask') void handlers.current.begin()
      else if (event === 'escape') handlers.current.close()
      else handlers.current.stop(true)
    })
  }, [])

  useStageKeys(stage.kind, handlers)

  return {
    ask,
    team,
    task,
    bots,
    stage,
    setStage,
    question,
    setQuestion,
    target,
    setTarget,
    recorder,
    close,
    start,
    transcribe,
    send,
  }
}

export type PointQuestion = ReturnType<typeof usePointQuestion>
