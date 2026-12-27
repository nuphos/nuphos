import { clsx } from 'clsx'
import { Monitor, X } from 'lucide-react'

import { api } from '../../api'
import { openSessionDesktop } from '../../app/workspace/openSessionDesktop'
import { t } from '../../i18n'
import { AgentAvatar } from '../agent/AgentAvatar'
import { AgentProviderIcon } from '../agent/panel/icons'
import { sectionClass } from '../agent/summary/ChatSummaryRows'
import { Button } from '../ui/button'
import { IconButton } from '../ui/icon-button'
import { toast } from '../ui/toast'

import { BotPublicSetting, BotSettingsFields } from './BotSettingsFields'

import type { AgentFace } from '../../api/agent-types'

/** The Bot itself, first in its chat's details: who it is, and its Task and Desktop. */
export function BotDetailsCard({
  teamId,
  bot,
  title,
  agent,
  loading = false,
  owned,
  onOpenTask,
  canOpenDesktop,
  onEdited,
  onClose,
}: {
  teamId: string
  bot: string
  title: string
  agent?: AgentFace
  loading?: boolean
  owned: boolean
  onOpenTask?: () => void
  canOpenDesktop: boolean
  onEdited: () => void
  /** Hides the details; the chat's heading opens them again. */
  onClose?: () => void
}) {
  if (loading)
    return (
      <section
        aria-busy="true"
        className={clsx(sectionClass, 'flex flex-col items-center gap-3 pt-5')}
      >
        <span className="size-14 rounded-full bg-state-hover" />
        <span className="h-4 w-24 rounded bg-state-hover" />
      </section>
    )

  const close = onClose && (
    <IconButton label={t('Close')} shortcut="mod+i" icon={<X />} onClick={onClose} />
  )

  return (
    <>
      <section
        aria-label={title}
        className={clsx(sectionClass, 'relative flex flex-col items-center pt-5 text-center')}
      >
        {close && <div className="absolute top-2 right-2">{close}</div>}
        {owned ? (
          <BotSettingsFields
            teamId={teamId}
            bot={bot}
            title={title}
            agent={agent}
            onEdited={onEdited}
          />
        ) : (
          <>
            <AgentAvatar
              agentId={bot}
              avatar={agent?.avatar}
              provider={agent?.provider}
              size={56}
            />
            <p className="mt-2.5 line-clamp-2 max-w-full px-6 text-[15px] font-semibold break-words text-main">
              {title}
            </p>
          </>
        )}
        {(onOpenTask !== undefined || canOpenDesktop) && (
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {onOpenTask && (
              <Button variant="secondary" size="sm" title={t('Open session')} onClick={onOpenTask}>
                <AgentProviderIcon provider={agent?.provider} className="size-3.5" />
                {t('Task')}
              </Button>
            )}
            {canOpenDesktop && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  openSessionDesktop(teamId, bot, api.openSessionDesktop).catch((error: unknown) =>
                    toast.apiError(t('Could not open the desktop'), error),
                  )
                }}
              >
                <Monitor className="size-3.5" />
                {t('Desktop')}
              </Button>
            )}
          </div>
        )}
      </section>
      {owned && <BotPublicSetting teamId={teamId} bot={bot} />}
    </>
  )
}
