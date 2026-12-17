import clsx from 'clsx'
import { AudioLines, Mic, MicOff, PhoneOff, X } from 'lucide-react'

import { t } from '../../i18n'
import { dismissCall, hangUpCall, setCallMuted } from '../../lib/live-voice/callStore'

import type { CallSnapshot } from '../../lib/live-voice/callStore'
import type { ReactNode } from 'react'

const ROUND = 'flex size-[30px] shrink-0 items-center justify-center rounded-full transition-colors'

export function MuteButton({ call }: { call: CallSnapshot }) {
  const label = call.muted ? t('Unmute') : t('Mute')

  return (
    <button
      type="button"
      onClick={() => setCallMuted(!call.muted)}
      disabled={call.phase !== 'live'}
      aria-pressed={call.muted}
      title={label}
      aria-label={label}
      className={clsx(
        ROUND,
        'disabled:opacity-40',
        call.muted
          ? 'bg-action-primary text-inverse'
          : 'bg-surface-sunken text-main enabled:hover:bg-state-hover',
      )}
    >
      {call.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
    </button>
  )
}

export function EndButton() {
  return (
    <button
      type="button"
      onClick={hangUpCall}
      title={t('End call')}
      aria-label={t('End call')}
      className={clsx(ROUND, 'bg-error text-white hover:bg-error/90')}
    >
      <PhoneOff className="h-4 w-4" />
    </button>
  )
}

/** Stays while the microphone is open, as the system's own indicator would. */
export function MicPill({ muted }: { muted: boolean }) {
  return (
    <span
      className={clsx(
        'flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px]',
        muted ? 'bg-surface-sunken text-secondary' : 'bg-error/10 text-error',
      )}
    >
      <span className={clsx('size-1.5 rounded-full', muted ? 'bg-tertiary' : 'bg-error')} />
      {muted ? t('Mic off') : t('Mic on')}
    </span>
  )
}

/** The call bar's box: a row of the call's face, title and controls, and chips under it. */
export function CallFrame({
  tone,
  face,
  title,
  detail,
  titleTone,
  children,
  chips,
}: {
  tone?: 'error'
  /** Static 32px Bot avatar for a Bot call; omitted for Tasks and ended notices. */
  face?: ReactNode
  title: string
  detail: string
  titleTone?: string
  children: ReactNode
  chips?: ReactNode
}) {
  return (
    <div
      role="region"
      aria-label={t('Voice call')}
      className={clsx(
        'mx-auto mb-2 w-full rounded-[14px] border bg-composer px-3 py-2.5',
        tone === 'error' ? 'border-error/60' : 'border-line-control/60',
      )}
    >
      <div className="flex items-center gap-3">
        {face ?? (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-secondary">
            <AudioLines className="h-4 w-4" />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={clsx('truncate text-[13px] font-medium', titleTone ?? 'text-main')}>
            {title}
          </span>
          <span className="truncate text-[12px] text-secondary">{detail}</span>
        </span>
        {children}
      </div>
      {chips}
    </div>
  )
}

/** Takes an ended call off the bar. */
export function DismissButton() {
  return (
    <button
      type="button"
      onClick={dismissCall}
      title={t('Close')}
      aria-label={t('Close')}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-secondary hover:bg-state-hover hover:text-main"
    >
      <X className="h-4 w-4" />
    </button>
  )
}
