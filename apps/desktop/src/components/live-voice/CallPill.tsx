import clsx from 'clsx'
import { AudioLines } from 'lucide-react'

import { openInApp } from '../../app/workspace/openInApp'
import { t } from '../../i18n'
import { callIsOpen, useLiveCall } from '../../lib/live-voice/callStore'
import { formatElapsed } from '../agent/panel/voiceDictation'
import { useTicking } from '../channels/useBotWork'

import { EndButton, MuteButton } from './callParts'

/** The window's call, in the header of any other conversation; a click goes back to it. */
export function CallPill({ sessionId }: { sessionId?: string | null }) {
  const call = useLiveCall()
  const shown = callIsOpen(call) && call.sessionId !== sessionId
  const now = useTicking(shown)

  if (!shown) return null

  return (
    <span className="titlebar-no-drag flex shrink-0 items-center gap-2 rounded-full border border-line-control/60 bg-composer py-0.5 pl-2.5 pr-0.5 text-[12px]">
      <button
        type="button"
        onClick={() =>
          openInApp(
            `/teams/${encodeURIComponent(call.teamId)}/agent/${encodeURIComponent(call.sessionId)}`,
          )
        }
        className="flex min-w-0 items-center gap-2 text-main"
      >
        <span className={clsx('size-1.5 rounded-full', call.muted ? 'bg-tertiary' : 'bg-error')} />
        <span className="max-w-40 truncate">{t('Call with {name}', { name: call.name })}</span>
        {call.liveAt !== undefined && (
          <span className="tabular-nums text-secondary">{formatElapsed(now - call.liveAt)}</span>
        )}
      </button>
      <MuteButton call={call} />
      <EndButton />
    </span>
  )
}

/** Marks the sidebar row of the conversation the window's call is with. */
export function CallingBadge({ sessionId }: { sessionId: string }) {
  const call = useLiveCall()

  if (!callIsOpen(call) || call.sessionId !== sessionId) return null

  return (
    <span
      title={t('In a call')}
      aria-label={t('In a call')}
      className="flex size-[18px] shrink-0 items-center justify-center text-error"
    >
      <AudioLines className="h-3.5 w-3.5" />
    </span>
  )
}
