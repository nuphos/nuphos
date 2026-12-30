import { Pause } from 'lucide-react'
import { Fragment, useCallback, useState } from 'react'
import { flushSync } from 'react-dom'

import { t } from '../../i18n'
import { showBotTrigger } from '../../lib/botDetailsPanel'
import { copyTransferImage } from '../agent/panel/copyTransferImage'
import { useAgentLinks } from '../agent/panel/useAgentLinks'
import { renderAtlasMentionLink, renderMemberMentionLink } from '../agent/panel/messageInlineLinks'
import { AGENT_MENTION } from '../agent/panel/messageMentionText'
import { parseMessageMetadata } from '../agent/panel/messageMetadata'
import { CONVERSATION_TAIL_LIMIT } from '../agent/panel/taskTranscript'
import { ContextMenu } from '../ContextMenu'
import { VoiceTranscriptNotice } from '../live-voice/VoiceTranscriptNotice'

import { endsInboxAnswer, replyTo, textOf } from './channelReply'
import { ChannelMessage } from './ChannelPost'
import { sentSinceOpening, startsTimeGap, timeGapLabel } from './chatTime'
import { Typing } from './ChannelTyping'
import { entityRefOfHref } from './entityRefParts'
import { EntityChip } from './EntityRefs'
import { EntitySheet } from './EntitySheet'
import { useOpenAtPost, usePostJump } from './postJump'
import { postMenuItems } from './postMenu'

import type {
  AgentMessageReply,
  AgentPersistedMessage,
  AgentTimelineEvent,
  ChannelAgent,
} from '../../api'
import type { Entity } from './EntityRefs'
import type { PostMenu } from './postMenu'
import type { ReactNode } from 'react'

/** Who posted: the sender's id, so consecutive posts from one sender form a run. */
function senderOf(message: AgentPersistedMessage): string | undefined {
  const metadata = parseMessageMetadata(message.metadata)

  return metadata?.sender.id
}

/** A line from the chat itself: its loop guard paused agents. */
function Notice({ event }: { event: AgentTimelineEvent }) {
  return (
    <div className="flex items-center gap-3 py-1">
      <span className="h-px flex-1 bg-surface-sunken" />
      <span className="flex items-center gap-1.5 rounded-full border border-line-control/60 bg-main px-3 py-1 text-[12px] text-secondary">
        <Pause className="h-3 w-3 shrink-0 text-warning" strokeWidth={2.5} />
        {t(
          'Bots paused after {count} replies to each other. They pick up again when someone posts.',
          { count: event.turns ?? 10 },
        )}
      </span>
      <span className="h-px flex-1 bg-surface-sunken" />
    </div>
  )
}

/** A line placed in the chat by its time, beside the posts. */
export type TimelineRow = { at: number; key: string; node: ReactNode }

const stamp = (value: string | undefined) => Date.parse(value ?? '') || 0
const postedAt = (message: AgentPersistedMessage) =>
  stamp(parseMessageMetadata(message.metadata)?.sentAt ?? message.createdAt)

/** Copying the image under the pointer, when the right-click landed on a chat image. */
function copyImageAction(
  target: EventTarget,
  teamId: string,
  channelId: string,
): (() => void) | undefined {
  if (!(target instanceof Element)) return
  const thumbnail = target.closest<HTMLElement>('[data-transfer-file-id]')

  if (!thumbnail) return
  const {
    transferGroupId: groupId,
    transferFileId: fileId,
    transferContentType: contentType,
  } = thumbnail.dataset

  if (!groupId || !fileId) return
  const fileName = thumbnail.querySelector('img')?.alt ?? ''

  return () => void copyTransferImage({ teamId, channelId, groupId, fileId, fileName, contentType })
}

/**
 * Where the drawn posts start. Opening draws the latest only, as a Task does: drawing every post
 * held the click that opened the chat (#4382). The rest are drawn on request, or for a link to one.
 */
function useRecentPosts(messages: AgentPersistedMessage[], channelId: string) {
  // The chat whose posts are all drawn: another chat opens with its latest again.
  const [whole, setWhole] = useState<string>()
  const from = whole === channelId ? 0 : Math.max(0, messages.length - CONVERSATION_TAIL_LIMIT)
  const jump = usePostJump(channelId)

  if (from > 0 && jump && messages.slice(0, from).some((message) => message.id === jump))
    setWhole(channelId)

  const showEarlier = () => {
    const top = messages[from]?.id

    flushSync(() => setWhole(channelId))
    // The post that was first stays where the reader was, with the earlier ones above it.
    if (top) document.querySelector(`[data-post-id="${CSS.escape(top)}"]`)?.scrollIntoView()
  }

  return { from, showEarlier }
}

export function ChannelMessages({
  messages,
  events,
  agents,
  viewerId,
  teamId,
  onOpenBot,
  onOpenNuphosLink,
  channelId,
  onReply,
  extraRows = [],
  fallbackBot,
  hideTyping = false,
  voiceTranscriptHeld = false,
}: {
  messages: AgentPersistedMessage[]
  events: AgentTimelineEvent[]
  agents: ChannelAgent[]
  viewerId: string
  teamId: string
  onOpenBot: (botId: string) => void
  onOpenNuphosLink?: (href: string, beside?: boolean) => boolean
  channelId: string
  /** Replies to a post; absent where the viewer cannot post. */
  onReply?: (reply: AgentMessageReply) => void
  /** Other lines in the timeline, such as the questions a Bot's chat waits on. */
  extraRows?: TimelineRow[]
  /** Compact fallback indicator when a 1:1 Bot or its sub-Task runs without another chat indicator. */
  fallbackBot?: ChannelAgent
  /** Suppresses the chat typing line while an open live voice call shows status in the call bar. */
  hideTyping?: boolean
  /** Shows a compact notice while call-period messages wait for the live voice call to end. */
  voiceTranscriptHeld?: boolean
}) {
  const renderAgentLink = useAgentLinks(teamId, onOpenNuphosLink)

  const replyToPost = (message: AgentPersistedMessage | undefined) => {
    const reply = message && replyTo(message)

    if (reply) onReply?.(reply)
  }

  useOpenAtPost(channelId, messages, (postId) =>
    replyToPost(messages.find((message) => message.id === postId)),
  )
  // A to-do or Inbox card a post names opens over the chat.
  const [sheet, setSheet] = useState<Entity | null>(null)
  const openTask = useCallback(
    (sessionId: string) => onOpenNuphosLink?.(`/teams/${teamId}/agent/${sessionId}`),
    [teamId, onOpenNuphosLink],
  )
  // Schedules and conversations are places: they open where they live.
  const openEntity = useCallback(
    (entity: Entity) => {
      const { sessionId } = entity.target

      if (entity.kind === 'thread') openTask(entity.id)
      else if (entity.kind !== 'trigger') setSheet(entity)
      else if (sessionId) {
        openTask(sessionId)
        showBotTrigger(sessionId, entity.id)
      }
    },
    [openTask],
  )
  // One function across renders: a new one makes every post rebuild its text,
  // which drops a selection the reader is dragging.
  const renderLink = useCallback(
    (href: string, children: ReactNode) => {
      const entity = entityRefOfHref(href)

      return (
        (entity && (
          <EntityChip teamId={teamId} entity={entity} onOpen={openEntity}>
            {children}
          </EntityChip>
        )) ??
        renderMemberMentionLink(href, children, teamId) ??
        renderAtlasMentionLink(href, children, onOpenNuphosLink) ??
        renderAgentLink(href, children)
      )
    },
    [teamId, renderAgentLink, onOpenNuphosLink, openEntity],
  )
  const links = {
    channelId,
    renderLink,
    onOpenEntity: openEntity,
    onLinkClick: onOpenNuphosLink,
    agentMentions: agents.flatMap((agent) =>
      agent.title ? [{ id: AGENT_MENTION + agent.sessionId, displayName: agent.title }] : [],
    ),
  }
  // What was here on opening stays put; only posts that arrive later spring in.
  const [openedAt] = useState(Date.now)
  // A post's right-click menu: what it can copy, and the reply it would start.
  const [menu, setMenu] = useState<(PostMenu & { x: number; y: number }) | null>(null)
  // A post of files alone, in a chat the viewer cannot reply in, has nothing to offer.
  const menuItems = menu ? postMenuItems(menu, onReply) : []
  const { from, showEarlier } = useRecentPosts(messages, channelId)
  // Posts and timeline lines in the order they happened.
  const rows: TimelineRow[] = [
    ...messages.slice(from).map((message, shown) => {
      const i = from + shown
      const at = postedAt(message)
      // A time above the post starts a new run, as in iMessage.
      const gap = startsTimeGap(at, i > 0 ? postedAt(messages[i - 1]!) : undefined)

      return {
        at,
        key: message.id,
        node: (
          <>
            {gap && (
              <div className="pt-2 text-center text-[11px] text-tertiary tabular-nums">
                {timeGapLabel(at)}
              </div>
            )}
            <ChannelMessage
              message={message}
              at={at}
              first={gap || i === 0 || senderOf(messages[i - 1]!) !== senderOf(message)}
              fresh={sentSinceOpening(at, openedAt)}
              viewerId={viewerId}
              teamId={teamId}
              links={links}
              onOpenBot={onOpenBot}
              answeredInInbox={endsInboxAnswer(messages, i)}
              onMenu={(event, selection) => {
                const reply = onReply && replyTo(message)
                const copyImage = copyImageAction(event.target, teamId, channelId)

                setMenu({
                  x: event.clientX,
                  y: event.clientY,
                  selection,
                  text: textOf(message),
                  ...(reply ? { reply } : {}),
                  ...(copyImage ? { copyImage } : {}),
                })
              }}
              onReply={onReply && (() => replyToPost(message))}
            />
          </>
        ),
      }
    }),
    ...events
      .filter((event) => event.kind === 'agents_paused')
      .filter((event) => from === 0 || stamp(event.at) >= postedAt(messages[from]!))
      .map((event) => ({
        at: stamp(event.at),
        key: `event-${event.kind}-${event.at}`,
        node: <Notice event={event} />,
      })),
    ...extraRows,
  ].sort((a, b) => a.at - b.at)

  return (
    <div className="flex flex-col gap-3">
      {from > 0 && (
        // Read by SessionFindBar: part of the chat is not in the DOM.
        <div data-earlier-messages className="flex justify-center py-1 text-[11.5px] text-tertiary">
          <button type="button" onClick={showEarlier} className="hover:text-main transition-colors">
            {t('Load earlier messages')}
          </button>
        </div>
      )}
      {rows.map((row) => (
        <Fragment key={row.key}>{row.node}</Fragment>
      ))}
      {voiceTranscriptHeld && <VoiceTranscriptNotice />}
      {!hideTyping && <Typing agents={agents} channelId={channelId} fallbackBot={fallbackBot} />}
      {sheet && (
        <EntitySheet
          teamId={teamId}
          entity={sheet}
          onClose={() => setSheet(null)}
          onOpenTask={openTask}
        />
      )}
      {menuItems.length > 0 && menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={menuItems} />
      )}
    </div>
  )
}
