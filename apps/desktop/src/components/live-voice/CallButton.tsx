import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { AudioLines, PhoneCall } from 'lucide-react'
import { useEffect, useState } from 'react'

import { openInApp } from '../../app/workspace/openInApp'
import { useTeamRole } from '../../hooks/useTeamRole'
import { t } from '../../i18n'
import { callIsOpen, startCall, useLiveCall } from '../../lib/live-voice/callStore'
import { comboParts, isMac } from '../../lib/platform'
import { voiceBillingPath, voiceUsageQuery } from '../../lib/query/voice'
import { isVoiceShortcut } from '../agent/panel/voiceDictation'
import { agentSessionsQuery } from '../sidebar/agentSessions'
import { AppAlertDialog } from '../ui/alert-dialog'
import { toast } from '../ui/toast'

import type { CallBot } from '../../lib/live-voice/callStore'
import type { ReactNode, RefObject } from 'react'

/** The conversation a call from this composer is with. */
export type CallTarget = {
  teamId: string
  sessionId: string
  /** Fallback name when the sidebar list has not loaded this chat yet. */
  name?: string
  /** Set for a 1:1 Bot chat; absent for a Task. */
  bot?: CallBot
  /** Why a call cannot start right now, e.g. an offline Bot. */
  disabledReason?: string
}

const SHORTCUT = comboParts('mod+shift+l', isMac).join(isMac ? '' : '+')

/**
 * The composer's primary slot while it is empty: Call, in place of Send. Typing brings
 * Send back; mod+shift+L in the editor calls either way. Without live voice on this
 * server the slot keeps `send`.
 */
export function CallButton({
  target,
  editor,
  empty,
  hero,
  send,
}: {
  target: CallTarget
  editor: RefObject<HTMLDivElement | null>
  empty: boolean
  hero: boolean
  send: ReactNode
}) {
  const { data: usage } = useQuery(voiceUsageQuery(target.teamId))
  const { data: title } = useQuery({
    ...agentSessionsQuery(target.teamId),
    select: (rows) => rows.find((row) => row.sessionId === target.sessionId)?.title,
  })
  const name = title || target.name || t('Task')
  const isAdmin = useTeamRole(target.teamId) === 'ADMINISTRATOR'
  const call = useLiveCall()
  const [replacing, setReplacing] = useState<string | null>(null)
  const inThisCall = callIsOpen(call) && call.sessionId === target.sessionId
  const disabled = inThisCall || Boolean(target.disabledReason)
  const available = usage?.available === true

  const dial = () =>
    void startCall({
      teamId: target.teamId,
      sessionId: target.sessionId,
      name,
      ...(target.bot ? { bot: target.bot } : {}),
    })

  const start = () => {
    if (disabled) return
    if (!usage?.subscribed) {
      toast.info(
        t('Live voice needs a subscription.'),
        isAdmin && usage?.billingUrl
          ? t('Subscribe to start voice calls.')
          : t('Ask a team administrator to subscribe.'),
        isAdmin && usage?.billingUrl
          ? {
              action: {
                label: t('Subscribe'),
                onClick: () => openInApp(voiceBillingPath(target.teamId)),
              },
            }
          : undefined,
      )

      return
    }
    if (callIsOpen(call)) setReplacing(call.name)
    else dial()
  }

  useEffect(() => {
    const el = editor.current

    if (!el || !available) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isVoiceShortcut(event, isMac, 'KeyL')) return
      event.preventDefault()
      event.stopPropagation()
      start()
    }

    el.addEventListener('keydown', onKeyDown)

    return () => el.removeEventListener('keydown', onKeyDown)
  })

  return (
    <>
      {available && empty ? (
        <span
          className="inline-flex"
          title={
            inThisCall
              ? t('In a call with {name}', { name })
              : (target.disabledReason ?? `${t('Start a voice call')} (${SHORTCUT})`)
          }
        >
          <button
            type="button"
            onClick={start}
            disabled={disabled}
            aria-label={t('Start a voice call')}
            className={clsx(
              hero ? 'h-8 w-8 rounded-full' : 'h-7 w-7 rounded-full',
              'flex items-center justify-center transition-colors',
              disabled
                ? 'cursor-not-allowed text-tertiary'
                : 'bg-action-primary text-inverse hover:bg-action-primary/90',
            )}
          >
            {inThisCall ? <PhoneCall className="h-4 w-4" /> : <AudioLines className="h-4 w-4" />}
          </button>
        </span>
      ) : (
        send
      )}
      <AppAlertDialog
        open={replacing !== null}
        title={t('End the call with {name}?', { name: replacing ?? '' })}
        description={t(
          'Starting a call with {next} ends the current one. {name} keeps working on any request already sent.',
          { next: name, name: replacing ?? '' },
        )}
        confirmLabel={t('End and call {next}', { next: name })}
        destructive
        icon={<PhoneCall className="h-4 w-4" />}
        onConfirm={dial}
        onClose={() => setReplacing(null)}
      />
    </>
  )
}
