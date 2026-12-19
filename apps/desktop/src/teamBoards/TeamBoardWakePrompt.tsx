import { useQuery } from '@tanstack/react-query'
import { Bot, CircleAlert, CircleCheck, Clock, X } from 'lucide-react'

import { api } from '../api'
import { AppAlertDialog } from '../components/ui/alert-dialog'
import { IconButton } from '../components/ui/icon-button'
import { t } from '../i18n'
import { queryKeys } from '../lib/query/keys'

import type { SentWake, useTeamBoardWake } from './useTeamBoardWake'

const POLL_MS = 3000

/** Asks before a Board page wakes the Bot. Drawn by the app, where the page cannot reach. */
export function TeamBoardWakeDialog({
  proposal,
  open,
  armed,
  confirm,
  close,
}: Pick<ReturnType<typeof useTeamBoardWake>, 'proposal' | 'open' | 'armed' | 'confirm' | 'close'>) {
  if (!proposal) return null
  const { requestId, botName, action, itemIds, itemLabels } = proposal

  return (
    <AppAlertDialog
      key={requestId}
      open={open}
      icon={<Bot className="h-4 w-4" strokeWidth={2} />}
      title={t('Wake {bot}?', { bot: botName })}
      description={
        <>
          <p>{t('This Board asks the Bot to do this. The Bot works with its owner’s access.')}</p>
          <dl className="mt-3 space-y-2">
            <div>
              <dt className="text-[12px] text-tertiary">{t('Action')}</dt>
              <dd className="break-words font-medium text-main">
                <bdi>{action}</bdi>
              </dd>
            </div>
            <div>
              <dt className="text-[12px] text-tertiary">{t('Selected items')}</dt>
              <dd className="max-h-40 overflow-y-auto text-main">
                {itemIds.length === 0 && t('None')}
                {itemIds.map((id, index) => (
                  <div key={id} className="truncate" title={itemLabels[index]}>
                    <bdi>{itemLabels[index]}</bdi>
                  </div>
                ))}
              </dd>
            </div>
          </dl>
        </>
      }
      confirmLabel={t('Wake Bot')}
      confirmDisabled={!armed}
      onConfirm={confirm}
      onClose={close}
    />
  )
}

const STATUS = {
  queued: {
    icon: <Clock className="h-3.5 w-3.5 shrink-0 text-tertiary" />,
    text: (vars: Record<string, string>) => t('Queued for {bot}: {action}', vars),
  },
  delivered: {
    icon: <CircleCheck className="h-3.5 w-3.5 shrink-0 text-success" />,
    text: (vars: Record<string, string>) => t('Delivered to {bot}: {action}', vars),
  },
  failed: {
    icon: <CircleAlert className="h-3.5 w-3.5 shrink-0 text-error" />,
    text: (vars: Record<string, string>) => t('Could not wake {bot}: {action}', vars),
  },
}

/** Where the last confirmed wake has got to, kept current until it ends. */
export function TeamBoardWakeStatus({
  teamId,
  boardId,
  sent: { proposal, receipt },
  onDismiss,
}: {
  teamId: string
  boardId: string
  sent: SentWake
  onDismiss: () => void
}) {
  const { requestId, botName, action } = proposal
  const { data } = useQuery({
    queryKey: queryKeys.teamBoardWake(teamId, boardId, requestId),
    queryFn: () => api.teamBoardWakeStatus(teamId, boardId, requestId),
    initialData: receipt,
    refetchInterval: ({ state }) => (state.data?.status === 'queued' ? POLL_MS : false),
  })
  const { icon, text } = STATUS[data.status]

  return (
    <div
      role="status"
      className="flex h-8 shrink-0 items-center gap-2 border-b border-line-control pl-3 pr-2 text-[12.5px] text-secondary"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{text({ bot: botName, action })}</span>
      <IconButton label={t('Dismiss')} icon={<X />} size="sm" onClick={onDismiss} />
    </div>
  )
}
