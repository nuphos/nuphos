import { clsx } from 'clsx'
import { Search } from 'lucide-react'
import { useRef, useState } from 'react'

import { useWorkspacePane } from '../../app/workspace/WorkspacePaneContext'
import { useFindShortcut } from '../../hooks/useFindShortcut'
import { t } from '../../i18n'
import { SessionParticipants } from '../agent/SessionParticipants'
import { CallPill } from '../live-voice/CallPill'
import { IconButton } from '../ui/icon-button'

import { ChannelHeading } from './BotDetails'
import { BotStatusPill } from './BotStatusPill'
import { ChannelSearch } from './ChannelSearch'

import type { UserInfo } from '../../types'
import type { useChannel } from './useChannel'
import type { ReactNode, RefObject } from 'react'

/** A channel's title row: its name, a Bot's status, and the people in a group chat. */
export function ChannelTitlebar({
  teamId,
  channelId,
  user,
  channel: { detail, chat, agents, refresh },
  title,
  bot,
  visible,
  dockOpen,
  grip,
  leading,
  className,
  scrollRef,
  onOpenTask,
  onOpenNuphosLink,
  onOpenComputers,
}: {
  teamId: string
  channelId: string
  user: UserInfo
  channel: Pick<ReturnType<typeof useChannel>, 'detail' | 'chat' | 'agents' | 'refresh'>
  title: string
  bot?: string
  visible: boolean
  dockOpen: boolean
  grip?: ReactNode
  leading?: ReactNode
  className?: string
  /** The transcript: the status pill scrolls it to a Bot's question, and ⌘F in it searches. */
  scrollRef: RefObject<HTMLDivElement | null>
  onOpenTask?: (sessionId: string) => void
  onOpenNuphosLink?: (href: string, beside?: boolean) => boolean
  onOpenComputers?: () => void
}) {
  const [searching, setSearching] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const paneActive = useWorkspacePane()?.active !== false

  useFindShortcut(scrollRef, searchRef, paneActive, setSearching)

  return (
    <div
      className={clsx(
        'workspace-agent-titlebar sheet-titlebar-row relative flex flex-shrink-0 items-center gap-2 pl-3',
        className,
        dockOpen ? 'pr-3' : 'pr-[var(--dock-toggle-pad)]',
      )}
    >
      {leading}
      <div className="titlebar-drag flex min-w-0 flex-1 self-stretch items-center gap-2 overflow-hidden text-[13px] font-medium text-secondary">
        <ChannelHeading teamId={teamId} chat={chat} title={title} visible={visible} />
        <BotStatusPill
          teamId={teamId}
          botId={bot}
          channelId={channelId}
          chat={scrollRef}
          onOpenTask={onOpenTask}
          onOpenLink={onOpenNuphosLink}
        />
      </div>
      <CallPill sessionId={channelId} />
      <IconButton
        label={t('Find in conversation')}
        shortcut="mod+f"
        icon={<Search />}
        disabled={!detail}
        onClick={() => setSearching(!searching)}
      />
      {/* A Bot's 1:1 chat stays the two of you; a group chat starts from "+" on Bots. */}
      {!bot && (
        <SessionParticipants
          key={channelId}
          sessionId={channelId}
          teamId={teamId}
          currentUserId={user.id}
          canManage={detail?.isOwner === true || detail?.canManage === true}
          onOpenComputers={onOpenComputers}
          channel={
            detail
              ? {
                  agents,
                  ownerId: detail.owner?.id ?? (detail.isOwner ? user.id : ''),
                  onAgentsChange: refresh,
                }
              : undefined
          }
        />
      )}
      {grip}
      {searching && detail && (
        <ChannelSearch
          {...{ teamId, channelId, detail }}
          inputRef={searchRef}
          onClose={() => setSearching(false)}
        />
      )}
    </div>
  )
}
