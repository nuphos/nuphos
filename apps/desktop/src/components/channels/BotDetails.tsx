import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef } from 'react'

import { usePaneId, useWorkspacePane } from '../../app/workspace/WorkspacePaneContext'
import { t } from '../../i18n'
import {
  dismissBotDetails,
  setBotDetailsNarrow,
  setBotDetailsOpen,
  useBotDetailsOpen,
  useBotSettingsAsk,
} from '../../lib/botDetailsPanel'
import { useChatSummaryDocked } from '../../lib/chatSummaryPanel'
import { botGuestChatsQuery } from '../../lib/query/team'
import { selectInboxQuestion } from '../../views/inbox/inboxSelection'
import { EditableConversationTitle } from '../agent/panel/ConversationTitleEditor'
import { useBypassControl } from '../agent/panel/sessionBypass'
import { sessionDesktopsOf } from '../agent/panel/shells'
import { ChatSummaryPanel } from '../agent/summary/ChatSummaryPanel'
import { useNoRoomBeside } from '../agent/summary/summaryPlacement'
import { useChatSummaryShortcut } from '../agent/summary/useChatSummaryShortcut'
import { useSessionInputRequests } from '../agent/summary/useSessionInputRequests'
import { useAgentSessions } from '../sidebar/agentSessions'
import { setSidebarMode } from '../sidebar/sidebarModeStore'
import { Kbd } from '../ui/kbd'
import { Tooltip } from '../ui/tooltip'

import { BotAccessSection } from './BotAccessSection'
import { botOfChannel } from './botChats'
import { BotDetailsCard } from './BotDetailsCard'
import { BotGuestChatsSection } from './BotGuestChatsSection'
import { BotPinnedBoardsSection } from './BotPinnedBoardsSection'
import { BotRuntimeSection } from './BotRuntimeSection'
import { BotSettingsMore } from './BotSettingsMore'
import { ChatHeaderIcon } from './channelParts'
import { canChangeGroupPhoto } from './canChangeGroupPhoto'
import { GroupPhotoButton } from './GroupPhotoButton'

import type { AgentConversation, ChannelAgent, ChannelFace } from '../../api'
import type { RuntimeExecution } from '../../lib/runtimeExecution'
import type { CredentialSelectorControl } from '../agent/panel/credentialSections'
import type { RuntimeControl } from '../agent/panel/RuntimeSelector'

/** A Bot chat's face and name: one button for the Bot's details beside the chat, as ⌘I is. */
function BotDetailsToggle({
  bot,
  faces,
  title,
  visible,
}: {
  bot: string
  faces?: ChannelFace[]
  title: string
  visible: boolean
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const open = useBotDetailsOpen(bot)
  const paneActive = useWorkspacePane()?.active !== false

  // A Task opened over the chat leaves it inert and takes ⌘I for its own panel.
  useChatSummaryShortcut(visible && paneActive, () => {
    if (ref.current?.closest('[inert]')) return false
    setBotDetailsOpen(bot, !open)

    return true
  })

  // The heading clips what overflows it, so the button stays inside it; a chevron says it opens
  // something, and points back once it has.
  return (
    <Tooltip
      side="bottom"
      content={
        <span className="flex items-center gap-2">
          {t('Bot details')}
          <Kbd combo="mod+i" />
        </span>
      }
    >
      <button
        ref={ref}
        type="button"
        data-summary-toggle
        aria-expanded={open}
        aria-label={t('Bot details')}
        onClick={() => setBotDetailsOpen(bot, !open)}
        className="group titlebar-no-drag flex h-7 min-w-0 shrink items-center gap-1.5 rounded-lg pr-1.5 pl-1 text-main outline-none hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-line-focus aria-expanded:bg-state-selected"
      >
        <ChatHeaderIcon faces={faces} title={title} loading={false} />
        <span className="ml-0.5 min-w-0 truncate">{title}</span>
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 text-tertiary transition-transform group-hover:text-secondary group-aria-expanded:rotate-180 group-aria-expanded:text-secondary motion-reduce:transition-none"
        />
      </button>
    </Tooltip>
  )
}

/** A chat's face and name in its header; a Bot's open the Bot's details, a group chat's owner renames it. */
export function ChannelHeading({
  teamId,
  chat,
  title,
  visible,
}: {
  teamId: string
  /** Undefined while the chat loads. */
  chat:
    | {
        sessionId: string
        isOwner?: boolean
        faces?: ChannelFace[]
        group?: true
        groupPhoto?: string
        external?: AgentConversation['external']
      }
    | undefined
  title: string
  visible: boolean
}) {
  const bot = botOfChannel(chat)

  if (bot) return <BotDetailsToggle bot={bot} faces={chat?.faces} title={title} visible={visible} />

  return (
    <>
      {chat && canChangeGroupPhoto(chat) ? (
        <GroupPhotoButton key={chat.sessionId} teamId={teamId} chat={chat} title={title} />
      ) : (
        <ChatHeaderIcon
          faces={chat?.faces}
          groupPhoto={chat?.groupPhoto}
          title={title}
          loading={!chat}
        />
      )}
      <span className="flex min-w-0 text-main">
        <EditableConversationTitle
          sessionId={chat?.sessionId ?? null}
          teamId={teamId}
          title={title}
          canRename={chat?.isOwner === true}
        />
      </span>
    </>
  )
}

/** The Task summary panel of the Bot's own session, led by a card of the Bot. `loading`: the chat has not loaded yet. */
export function BotDetailsPanel({
  teamId,
  bot,
  title,
  agents,
  loading,
  owned,
  botState,
  onOpenTask,
  onEdited,
  onOpenSession,
  onOpenLink,
  onEditTrigger,
  credentials,
  runtime,
  asked,
  readable = true,
}: {
  teamId: string
  bot: string
  /** Changes each time a post names this Bot: the details open once the width is measured. */
  asked?: object
  /** False where the server hides the Bot's own settings from the viewer: a group chat's other members. */
  readable?: boolean
  title: string
  agents: ChannelAgent[]
  loading: boolean
  owned: boolean
  botState: RuntimeExecution | undefined
  onOpenTask?: (sessionId: string) => void
  onEdited: () => void
  onOpenSession: (sessionId: string) => void
  /** Opens a Nuphos link; `beside` puts it in a pane next to the chat. */
  onOpenLink?: (href: string, beside?: boolean) => void
  /** Starts this message to the Bot in the chat's composer. */
  onEditTrigger?: (message: string) => void
  /** The Bot's selection, for its Access section; undefined until it loads. */
  credentials: CredentialSelectorControl | undefined
  /** The owner's control of the Bot's runtime, for its Runtime section. */
  runtime: RuntimeControl | undefined
}) {
  const frameRef = useRef<HTMLSpanElement>(null) // Spans the chat: do the details fit beside?
  const narrow = useNoRoomBeside(frameRef, useChatSummaryDocked(usePaneId()))
  const bypassControl = useBypassControl(readable ? bot : undefined)
  const inputQueue = useSessionInputRequests(bot, teamId)
  const { data: guestChats } = useQuery({ ...botGuestChatsQuery(teamId, bot), enabled: owned })
  // The sidebar's row of the Bot stands in until the chat loads.
  const listed = useAgentSessions(teamId).data?.find((row) => row.sessionId === bot)
  const agent = agents.find((face) => face.sessionId === bot) ?? {
    avatar: listed?.avatar,
    provider: listed?.agentRuntime,
  }
  const open = useBotDetailsOpen(bot)
  const settingsAsk = useBotSettingsAsk()
  const handled = useRef<object | undefined>(undefined)
  const settling = useRef(false)

  useLayoutEffect(() => {
    if (narrow === undefined) return
    setBotDetailsNarrow(bot, narrow)
    if (settingsAsk === bot) setBotDetailsOpen(bot, true)
    // The first width may be stale; the measure that follows it in the same frame corrects it.
    if (asked && (handled.current !== asked || settling.current)) {
      handled.current = asked
      settling.current = true
      setBotDetailsOpen(bot, true)
      requestAnimationFrame(() => {
        settling.current = false
      })
    }
  }, [bot, narrow, asked, settingsAsk])
  useEffect(() => () => setBotDetailsNarrow(bot, false), [bot])

  return (
    <>
      <span ref={frameRef} aria-hidden className="pointer-events-none absolute inset-0" />
      <ChatSummaryPanel
        // Closed until measured, so a narrow window does not show them beside first.
        open={narrow !== undefined && open}
        popover={narrow === true}
        label={t('Bot details')}
        onClose={() => setBotDetailsOpen(bot, false)}
        onDismiss={() => dismissBotDetails(bot)}
        sessionId={bot}
        teamId={teamId}
        onOpenLink={(url) => onOpenLink?.(url)}
        onOpenSession={onOpenSession}
        onOpenRequest={(sessionId) => onOpenSession(sessionId)}
        // A Bot's questions, its own and its Tasks', are answered in the Inbox, open on the one picked.
        onSelectRequest={(request) => {
          // As the Inbox tab and then the question would: the sidebar shows the Inbox list too.
          setSidebarMode(teamId, 2)
          selectInboxQuestion(teamId, request.inputRequest.id)
          onOpenLink?.(`/teams/${teamId}/inbox`)
        }}
        requests={inputQueue.requests}
        requestsLoaded={inputQueue.loaded}
        requestsFailed={inputQueue.failed}
        teammates={
          owned && guestChats?.length ? (
            <BotGuestChatsSection teamId={teamId} bot={bot} chats={guestChats} />
          ) : undefined
        }
        afterRequests={
          owned && listed ? (
            <BotSettingsMore
              key={bot}
              teamId={teamId}
              bot={bot}
              title={title}
              instructions={listed.instructions ?? ''}
              onEdited={onEdited}
              onEditTrigger={onEditTrigger}
            />
          ) : null
        }
        access={
          <BotAccessSection credentials={credentials} bypassControl={bypassControl} owned={owned} />
        }
        lead={
          <>
            <BotDetailsCard
              key={bot}
              teamId={teamId}
              bot={bot}
              title={title}
              agent={agent}
              loading={loading && !listed}
              owned={owned}
              onOpenTask={onOpenTask && (() => onOpenTask(bot))}
              canOpenDesktop={
                sessionDesktopsOf(teamId, { runtimeState: botState, foreign: !owned }).canOpen ===
                true
              }
              onEdited={onEdited}
              onClose={() => setBotDetailsOpen(bot, false)}
            />
            <BotRuntimeSection
              teamId={teamId}
              bot={bot}
              runtime={runtime}
              listed={listed}
              owned={owned}
              readable={readable}
            />
            {readable && (
              <BotPinnedBoardsSection
                teamId={teamId}
                bot={bot}
                owned={owned}
                onOpenBoard={(href) => onOpenLink?.(href)}
              />
            )}
          </>
        }
      />
    </>
  )
}
