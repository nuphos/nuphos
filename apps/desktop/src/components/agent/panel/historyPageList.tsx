import { faSlack } from '@fortawesome/free-brands-svg-icons'
import { Archive, Loader2, Pencil } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../../i18n'
import { useAgentUnreadSessions } from '../../../lib/agentUnreadSessions'
import { openBotSettingsInApp } from '../../channels/botChannel'
import { ContextMenu } from '../../ContextMenu'

import { RenameConversationDialog } from './ConversationTitleEditor'
import { HistoryConversationRow } from './historyRows'
import { pickUpConversationInSlack } from './slackPickup'

import type { AgentConversation } from '../../../api'
import type { ContextMenuItem } from '../../ContextMenu'
import type { MouseEvent, RefObject } from 'react'

type RowMenuState = {
  x: number
  y: number
  conversation: AgentConversation
}

/** A Bot is archived as a Bot, anything else as a Task. */
function archiveLabel(conversation: AgentConversation): string {
  return conversation.avatar ? t('Archive Bot') : t('Archive Task')
}

function ArchiveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="mr-2 hidden h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-tertiary outline-none transition-colors hover:bg-state-hover hover:text-main focus-visible:inline-flex focus-visible:bg-state-hover group-hover:inline-flex"
    >
      <Archive className="h-3.5 w-3.5" strokeWidth={1.8} />
    </button>
  )
}

export function HistoryPageList({
  items,
  loading,
  debouncedQuery,
  ownerId,
  historyScope,
  teamId,
  openingSessionId,
  selectedSessionId,
  layout,
  selectedRowRef,
  hasMore,
  sentinelRef,
  loadingMore,
  loadMore,
  onOpenConversation,
  onArchive,
}: {
  items: AgentConversation[]
  loading: boolean
  debouncedQuery: string
  ownerId: string | null
  historyScope: 'mine' | 'team'
  teamId?: string
  openingSessionId: string | null
  selectedSessionId: string | null
  layout: 'page' | 'rail'
  selectedRowRef: RefObject<HTMLDivElement | null>
  hasMore: boolean
  sentinelRef: RefObject<HTMLDivElement | null>
  loadingMore: boolean
  loadMore: () => Promise<void>
  onOpenConversation: (sessionId: string, titleHint?: string, newTab?: boolean) => void
  onArchive: (conversation: AgentConversation) => Promise<void>
}) {
  const [renameTarget, setRenameTarget] = useState<AgentConversation | null>(null)
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null)
  const unreadSessions = useAgentUnreadSessions()

  // Rename and Slack pick-up are the owner's (pick-up binds the thread to the
  // owner's DM). Archive follows the server's canArchive, so a participant can
  // archive a teammate's Task for themselves alone.
  const isOwn = (conversation: AgentConversation) =>
    historyScope === 'mine' || conversation.isOwner === true
  const canArchive = (conversation: AgentConversation) =>
    conversation.canArchive ?? (isOwn(conversation) || conversation.canManage === true)

  const openRowMenu = (event: MouseEvent, conversation: AgentConversation) => {
    event.preventDefault()
    setRowMenu({ x: event.clientX, y: event.clientY, conversation })
  }

  if (items.length === 0) {
    return (
      <div className="px-3 py-4 text-[12.5px] text-tertiary">
        {loading
          ? t('Loading…')
          : debouncedQuery
            ? t('No Bots or tasks match your search.')
            : ownerId
              ? t('No tasks from this member yet.')
              : historyScope === 'team'
                ? t('No team tasks yet.')
                : t("You haven't started any tasks yet.")}
      </div>
    )
  }

  return (
    <>
      {items.map((conversation) => (
        <HistoryConversationRow
          key={conversation.sessionId}
          conversation={conversation}
          unread={!conversation.parentSessionId && unreadSessions.has(conversation.sessionId)}
          opening={openingSessionId === conversation.sessionId}
          selected={selectedSessionId === conversation.sessionId}
          rowRef={selectedSessionId === conversation.sessionId ? selectedRowRef : undefined}
          compact={layout === 'rail'}
          className={layout === 'rail' ? undefined : 'sketch-divider-bottom'}
          titleClassName="text-[13px]"
          timeClassName="mt-1"
          avatarSize={layout === 'rail' ? 25 : 28}
          onOpenConversation={(sessionId) =>
            onOpenConversation(sessionId, conversation.title || conversation.firstMessage)
          }
          onContextMenu={
            canArchive(conversation) ? (event) => openRowMenu(event, conversation) : undefined
          }
          trailing={
            canArchive(conversation) ? (
              <ArchiveButton
                label={archiveLabel(conversation)}
                onClick={() => void onArchive(conversation)}
              />
            ) : undefined
          }
        />
      ))}
      {renameTarget && teamId && (
        <RenameConversationDialog
          key={renameTarget.sessionId}
          sessionId={renameTarget.sessionId}
          teamId={teamId}
          title={renameTarget.title}
          onClose={() => setRenameTarget(null)}
        />
      )}
      {rowMenu && (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          items={[
            ...(isOwn(rowMenu.conversation)
              ? ([
                  {
                    key: 'rename',
                    label: rowMenu.conversation.avatar ? t('Edit Bot') : t('Rename task'),
                    icon: Pencil,
                    disabled: !teamId,
                    onSelect: () => {
                      if (rowMenu.conversation.avatar && teamId) {
                        void openBotSettingsInApp(teamId, rowMenu.conversation.sessionId)

                        return
                      }
                      setRenameTarget(rowMenu.conversation)
                    },
                  },
                  {
                    key: 'slack-pickup',
                    label: rowMenu.conversation.activitySource?.linkedSlackThread
                      ? t('Open Slack thread')
                      : t('Pick up in Slack'),
                    icon: faSlack,
                    onSelect: () =>
                      pickUpConversationInSlack(rowMenu.conversation.sessionId, teamId),
                  },
                  { key: 'sep', separator: true },
                ] satisfies ContextMenuItem[])
              : []),
            {
              key: 'archive',
              label: archiveLabel(rowMenu.conversation),
              icon: Archive,
              onSelect: () => onArchive(rowMenu.conversation),
            },
          ]}
          onClose={() => setRowMenu(null)}
        />
      )}
      {hasMore && (
        <div ref={sentinelRef} className="flex items-center justify-center py-3">
          {loadingMore ? (
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
          ) : (
            <button
              onClick={() => void loadMore()}
              className="text-[12px] text-tertiary transition-colors hover:text-main"
            >
              {t('Load more')}
            </button>
          )}
        </div>
      )}
    </>
  )
}
