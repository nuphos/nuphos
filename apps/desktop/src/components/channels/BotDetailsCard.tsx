import { clsx } from 'clsx'
import { Monitor, Pencil, RefreshCw, X } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { openSessionDesktop } from '../../app/workspace/openSessionDesktop'
import { t } from '../../i18n'
import { AgentAvatar } from '../agent/AgentAvatar'
import { EditBotDialog } from '../agent/EditBotDialog'
import { AgentProviderIcon } from '../agent/panel/icons'
import { announceTimelineChange } from '../agent/panel/timelineEvents'
import { sectionClass } from '../agent/summary/ChatSummaryRows'
import { ConfirmDialog } from '../ConfirmDialog'
import { Button } from '../ui/button'
import { IconButton } from '../ui/icon-button'
import { toast } from '../ui/toast'
import { Tooltip } from '../ui/tooltip'

import type { AgentFace } from '../../api/agent-types'

/** Its owner starts the Bot fresh: the same Bot, whose next reply opens a new conversation. */
function StartFreshButton({
  teamId,
  bot,
  title,
  replying,
  onStarted,
}: {
  teamId: string
  bot: string
  title: string
  replying: boolean
  onStarted: () => void
}) {
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <Tooltip
        content={t('Wait for {bot} to finish replying', { bot: title })}
        disabled={!replying}
      >
        <Button
          variant="secondary"
          size="sm"
          disabled={replying}
          focusableWhenDisabled
          onClick={() => setConfirming(true)}
        >
          <RefreshCw className="size-3.5" />
          {t('Start fresh')}
        </Button>
      </Tooltip>
      <ConfirmDialog
        open={confirming}
        title={t('Start {bot} fresh?', { bot: title })}
        description={t(
          '{bot} keeps its name, instructions, connections, sharing and helper Bots. Its next reply starts from a clean context that carries over only the last few messages, so it reads less and costs less. Earlier messages stay here.',
          { bot: title },
        )}
        confirmLabel={t('Start fresh')}
        icon={<RefreshCw className="h-4 w-4" strokeWidth={2} />}
        onConfirm={async () => {
          try {
            await api.agentStartBotFresh(bot, teamId)
            announceTimelineChange(bot)
            onStarted()
          } catch (error) {
            toast.apiError(t('Could not start {bot} fresh', { bot: title }), error)
          }
        }}
        onClose={() => setConfirming(false)}
      />
    </>
  )
}

/** The Bot itself, first in its chat's details: who it is, its Task and Desktop, and Start fresh. */
export function BotDetailsCard({
  teamId,
  bot,
  title,
  agent,
  loading = false,
  owned,
  onOpenTask,
  canOpenDesktop,
  replying,
  onEdited,
  onEditTrigger,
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
  /** Its turn is running: Start fresh waits for it. */
  replying?: boolean
  onEdited: () => void
  /** Starts this message to the Bot in the chat's composer. */
  onEditTrigger?: (message: string) => void
  /** Hides the details; the chat's heading opens them again. */
  onClose?: () => void
}) {
  const [editing, setEditing] = useState(false)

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

  return (
    <section
      aria-label={title}
      className={clsx(sectionClass, 'relative flex flex-col items-center pt-5 text-center')}
    >
      {(owned || onClose) && (
        <div className="absolute top-2 right-2 flex items-center gap-0.5">
          {owned && (
            <IconButton label={t('Edit Bot')} icon={<Pencil />} onClick={() => setEditing(true)} />
          )}
          {onClose && (
            <IconButton label={t('Close')} shortcut="mod+i" icon={<X />} onClick={onClose} />
          )}
        </div>
      )}
      <AgentAvatar agentId={bot} avatar={agent?.avatar} provider={agent?.provider} size={56} />
      <p className="mt-2.5 max-w-full truncate px-16 text-[15px] font-semibold text-main">
        {title}
      </p>
      {(onOpenTask !== undefined || canOpenDesktop || owned) && (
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
          {owned && (
            <StartFreshButton
              teamId={teamId}
              bot={bot}
              title={title}
              replying={Boolean(replying)}
              onStarted={onEdited}
            />
          )}
        </div>
      )}
      {editing && (
        <EditBotDialog
          sessionId={bot}
          teamId={teamId}
          title={title}
          onEditTrigger={onEditTrigger}
          onClose={() => {
            setEditing(false)
            onEdited()
          }}
        />
      )}
    </section>
  )
}
