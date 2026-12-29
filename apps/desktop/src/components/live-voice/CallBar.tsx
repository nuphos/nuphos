import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, CircleHelp, Clock, Loader2, X } from 'lucide-react'

import { openInApp } from '../../app/workspace/openInApp'
import { useTeamRole } from '../../hooks/useTeamRole'
import { t } from '../../i18n'
import { useLiveCall } from '../../lib/live-voice/callStore'
import { resetDate, voiceBillingPath, voiceUsageQuery } from '../../lib/query/voice'
import { AgentAvatar } from '../agent/AgentAvatar'
import { Waveform } from '../agent/panel/DictationBar'
import { formatElapsed } from '../agent/panel/voiceDictation'
import { useSessionInputRequests } from '../agent/summary/useSessionInputRequests'
import { useTicking } from '../channels/useBotWork'

import { CallFrame, EndButton, MicPill, MuteButton } from './callParts'
import { CallNotice } from './CallNotice'

import type { CallSnapshot } from '../../lib/live-voice/callStore'
import type { CallRequest } from '../../lib/live-voice/startLiveVoice'

/** The minutes left this month at which the bar starts to say so. */
const LOW_SECONDS = 4 * 60
/** How long a finished request's chip stays. */
const DONE_SHOWN_MS = 8_000

/** What the open call is doing, in two lines. */
function liveTitle(
  call: CallSnapshot,
  requests: CallRequest[],
): { title: string; detail: string; titleTone?: string } {
  const { name } = call
  const asked = (status: CallRequest['status']) => requests.some((r) => r.status === status)

  if (call.phase === 'connecting')
    return { title: t('Connecting…'), detail: t('Calling {name}', { name }) }
  if (call.phase === 'reconnecting')
    return {
      title: t('Reconnecting…'),
      detail: t('Your call is still open'),
      titleTone: 'text-warning',
    }
  if (call.muted) return { title: t('Muted'), detail: t('Mic is off · call still open') }
  if (call.speaking)
    return { title: t('{name} is speaking', { name }), detail: t('Speak to interrupt') }
  if (asked('question'))
    return { title: t('Listening'), detail: t('{name} needs your answer', { name }) }
  if (asked('working'))
    return { title: t('Listening'), detail: t('{name} is working in the background', { name }) }

  return { title: t('Listening'), detail: t('Talking with {name}', { name }) }
}

const CHIP_ICON = {
  working: <Loader2 className="h-3.5 w-3.5 animate-spin text-secondary" />,
  question: <CircleHelp className="h-3.5 w-3.5 text-status-attention" />,
  done: <Check className="h-3.5 w-3.5 text-success" />,
  failed: <X className="h-3.5 w-3.5 text-error" />,
}

const CHIP_FILL = {
  working: 'bg-surface-sunken',
  question: 'bg-status-attention/10',
  done: 'bg-success/10',
  failed: 'bg-error/10',
}

function chipText(request: CallRequest) {
  if (request.status === 'question')
    return t('{question} · answer it in the chat', { question: request.question ?? request.text })
  if (request.status === 'done')
    return t('{request} · full answer appears after the call', { request: request.text })
  if (request.status === 'failed')
    return t("{request} didn't finish · details after the call", { request: request.text })

  return request.text
}

/** One thing the caller asked the agent, and how far it got. */
function RequestChip({ request, now }: { request: CallRequest; now: number }) {
  return (
    <span
      className={clsx(
        'flex min-w-0 max-w-full items-center gap-2 rounded-md px-2 py-1 text-[12px] text-main',
        CHIP_FILL[request.status],
      )}
    >
      {CHIP_ICON[request.status]}
      <span className="truncate">{chipText(request)}</span>
      {request.status === 'working' && (
        <span className="tabular-nums text-tertiary">{formatElapsed(now - request.startedAt)}</span>
      )}
    </span>
  )
}

function LowMinutesChip({ call, now }: { call: CallSnapshot; now: number }) {
  const { data: usage } = useQuery(voiceUsageQuery(call.teamId))
  const isAdmin = useTeamRole(call.teamId) === 'ADMINISTRATOR'

  if (!call.remaining) return null
  const left = call.remaining.seconds - (now - call.remaining.at) / 1000

  if (left > LOW_SECONDS) return null
  const minutes = Math.max(0, Math.floor(left / 60))

  return (
    <span className="flex items-center gap-2 rounded-md bg-warning/10 px-2 py-1 text-[12px] text-main">
      <Clock className="h-3.5 w-3.5 text-warning" />
      {usage
        ? t('{minutes} min left this month · resets {date}', {
            minutes,
            date: resetDate(usage.resetsAt),
          })
        : t('{minutes} min left this month', { minutes })}
      {isAdmin && usage?.billingUrl && (
        <button
          type="button"
          onClick={() => openInApp(voiceBillingPath(call.teamId))}
          className="text-link hover:underline"
        >
          {t('Manage plan')}
        </button>
      )}
    </span>
  )
}

function OpenCall({ call }: { call: CallSnapshot }) {
  const now = useTicking(true)
  const questionTarget = call.bot ? (call.bot.questionsSessionId ?? null) : call.sessionId
  const { requests: open } = useSessionInputRequests(questionTarget, call.teamId)
  // A question shows while it is open in the chat, a finished request for a while.
  const requests = call.requests.filter((request) =>
    request.status === 'question'
      ? open.some(({ inputRequest }) => inputRequest.question === request.question)
      : request.status !== 'done' || now - request.changedAt < DONE_SHOWN_MS,
  )
  const { title, detail, titleTone } = liveTitle(call, requests)
  const settling = call.phase === 'connecting' || call.phase === 'reconnecting'
  const botFace = call.bot?.face?.agent
    ? { id: call.bot.face.id, ...call.bot.face.agent }
    : undefined

  return (
    <CallFrame
      face={
        botFace && (
          <AgentAvatar
            agentId={botFace.id}
            avatar={botFace.avatar}
            avatarBackground={botFace.avatarBackground}
            provider={botFace.provider}
            size={32}
          />
        )
      }
      title={title}
      detail={detail}
      titleTone={titleTone}
      chips={
        <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
          {requests.map((request) => (
            <RequestChip key={request.id} request={request} now={now} />
          ))}
          <LowMinutesChip call={call} now={now} />
        </div>
      }
    >
      <span className={clsx('flex w-32 shrink-0', call.phase === 'reconnecting' && 'opacity-40')}>
        <Waveform
          levels={call.phase === 'live' && !call.muted ? call.levels : []}
          tone={call.speaking ? 'text-link' : 'text-main'}
        />
      </span>
      {settling && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-secondary" />}
      {call.phase !== 'connecting' && <MicPill muted={call.muted} />}
      {call.liveAt !== undefined && (
        <span className="w-12 shrink-0 text-right text-[12px] tabular-nums text-secondary">
          {formatElapsed(now - call.liveAt)}
        </span>
      )}
      {call.phase !== 'connecting' && <MuteButton call={call} />}
      <EndButton />
    </CallFrame>
  )
}

/**
 * The call bar, above the composer of the conversation the window's call is with: the call's
 * state and controls, what the caller asked the agent and how far it got, and how it ended.
 */
export function CallBar({ sessionId }: { sessionId: string }) {
  const call = useLiveCall()

  if (call?.sessionId !== sessionId) return null
  if (call.end) return <CallNotice call={call} end={call.end} />

  return <OpenCall call={call} />
}
