import clsx from 'clsx'
import { Inbox } from 'lucide-react'

import { t } from '../../i18n'
import { trustedAvatarURL } from '../../lib/avatarUrl'
import { splitAtTables } from '../../lib/splitAtTables'
import { AgentAvatar } from '../agent/AgentAvatar'
import { MessageResponse } from '../agent/MessageResponse'
import { linkMentions } from '../agent/panel/messageMentionText'
import { parseMessageMetadata } from '../agent/panel/messageMetadata'
import { ReplyQuote } from '../agent/panel/ReplyQuote'
import { hasVisualizeFence } from '../agent/visualize/visualizeSandbox'
import { Avatar } from '../Avatar'
import { AddReactionButton, ReactionChips } from '../reactions/MessageReactions'
import { useReactionTarget } from '../reactions/useReactionTarget'

import { AgentBubbles } from './AgentBubbles'
import { ChannelFiles } from './ChannelFiles'
import { textOf } from './channelReply'
import { isChannelRecord, speaksInChannel } from './channelSpeakers'
import { exactTime } from './chatTime'
import { CreatedTriggersLine } from './CreatedTriggersLine'
import { DecisionRecord } from './DecisionRecord'
import { entityRefsOf, linkEntityRefs } from './entityRefParts'
import { EntityTray } from './EntityRefs'
import { channelFiles } from './postFiles'
import { ReplyButton } from './ReplyButton'
import { usePostRefs } from './usePostRefs'

import type { AgentMessageMention, AgentPersistedMessage } from '../../api'
import type { OpenEntity } from './EntityRefs'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'

export type Links = {
  renderLink: (href: string, children: ReactNode) => ReactNode
  onLinkClick?: (href: string, beside?: boolean) => boolean
  /** The chat: its files load through it, so every member sees them. */
  channelId: string
  /** The chat's agents, named as a post's `@Name` addresses them. */
  agentMentions?: AgentMessageMention[]
  /** Opens a Nuphos object a post names (#6602); without it, a post shows none. */
  onOpenEntity?: OpenEntity
}

/**
 * One post: yours on the right in a bubble a shade apart, everyone else's on
 * the left in one filled bubble, agent or person alike. The first post of a run carries the avatar and name; an agent's open its Bot details.
 */
export function ChannelMessage({
  message,
  at,
  first,
  fresh,
  viewerId,
  teamId,
  links,
  onOpenBot,
  onMenu,
  onReply,
  answeredInInbox,
}: {
  message: AgentPersistedMessage
  /** When it was posted: the exact time shows on hover. */
  at: number
  first: boolean
  /** Arrived while the channel was open: it springs in. */
  fresh: boolean
  viewerId: string
  teamId: string
  /** The same link handling as a conversation's messages: Nuphos links open in the app. */
  links: Links
  /** An agent's face and name open its Bot details. */
  onOpenBot: (botId: string) => void
  /** Right-click: the post's menu, with the text selected in it, if any, to copy. */
  onMenu?: (event: ReactMouseEvent, selection: string) => void
  /** Replies to the post from the button beside it on hover; absent where the viewer cannot. */
  onReply?: () => void
  /** The last post of an answer given in the Inbox: it says so beneath. */
  answeredInInbox?: boolean
}) {
  const reactTo = useReactionTarget(teamId, links.channelId, Boolean(onReply))
  const metadata = parseMessageMetadata(message.metadata)
  const text = textOf(message)
  const posted = channelFiles(message)
  const refs = links.onOpenEntity ? entityRefsOf(message) : []
  const attached = usePostRefs(message, text, links.renderLink)

  // What Nuphos records in the chat (an answer, a new owner): a muted line, never a person's post.
  if (metadata && isChannelRecord(metadata.sender) && text) return <DecisionRecord text={text} />
  // A channel shows people and agents only; any other sender is not a post.
  if (!metadata || !speaksInChannel(metadata.sender) || (!text && !posted.any && !refs.length))
    return null
  const { sender } = metadata
  const agentId = sender.type === 'agent' ? sender.id : null
  const open = agentId ? () => onOpenBot(sender.id) : null
  // People last, so a person keeps a name an agent shares.
  const words = linkMentions(attached.link(linkEntityRefs(text)), [
    ...(links.agentMentions ?? []),
    ...(metadata.mentions ?? []),
  ])
  // An agent's table leaves the bubble and takes the reading width.
  const segments = agentId ? splitAtTables(words) : []
  const tabled = segments.some((segment) => segment.table)
  // A live visualization takes the column's full width, as wide as the longest
  // text bubble, instead of shrinking the bubble to its words.
  const wide = tabled || (Boolean(agentId) && hasVisualizeFence(text))
  const render = (markdown: string) => (
    <MessageResponse
      teamId={teamId}
      className="[&_p]:whitespace-pre-wrap"
      // An agent's ```nuphos-visualize runs live, as in its own conversation; a person's stays code.
      visualize={Boolean(agentId)}
      renderLink={attached.renderLink}
      onLinkClick={links.onLinkClick}
    >
      {markdown}
    </MessageResponse>
  )
  const body = render(words)

  const mine = !agentId && sender.id === viewerId
  // A person's files show above their words and an agent's below, as in a conversation.
  const shown = (files: typeof posted) => (
    <ChannelFiles files={files} teamId={teamId} channelId={links.channelId} mine={mine} />
  )
  const files = shown({ ...posted, downloads: [] })
  const quote = metadata.replyTo && (
    <ReplyQuote reply={metadata.replyTo} mine={mine && Boolean(text)} standalone={!text} />
  )
  const answered = answeredInInbox && (
    <span className="flex items-center gap-1 px-1 text-[11px] leading-4 text-tertiary">
      <Inbox size={11} aria-hidden />
      {t('Answered in Inbox')}
    </span>
  )
  const chips = <ReactionChips target={reactTo} message={message} align={mine ? 'end' : 'start'} />
  // Keep Reply closest to the bubble, including for attachment-only posts.
  const actions = onReply && (
    <div
      className={clsx(
        'flex shrink-0 items-center gap-1',
        text ? 'absolute top-1/2 -translate-y-1/2' : 'self-center',
        mine && 'flex-row-reverse',
        text && (mine ? 'right-full mr-2.5' : 'left-full ml-2.5'),
      )}
    >
      <ReplyButton onReply={onReply} />
      {reactTo && (
        <AddReactionButton
          target={reactTo}
          message={message}
          className="size-7 rounded-full opacity-0 focus-visible:opacity-100 group-hover/post:opacity-100"
        />
      )}
    </div>
  )
  const room = onReply && <div className={clsx('shrink-0', reactTo ? 'w-[60px]' : 'w-7')} />
  const post = {
    'data-post-id': message.id,
    title: exactTime(at),
    // Desktop has no native menu to copy a selection from, so the post's menu offers it (#5107).
    onContextMenu: (event: ReactMouseEvent) => {
      if (!onMenu || !event.currentTarget.contains(event.target as Node)) return
      event.preventDefault()
      onMenu(event, selectedIn(event.currentTarget))
    },
  }

  if (mine)
    return attached.wrap(
      <div className="group/post flex w-full items-start justify-end gap-2.5 [container-type:inline-size]">
        {/* With text the button rides the bubble; this keeps its room in the row. */}
        {text ? room : actions}
        <div {...post} className="flex min-w-0 max-w-[85%] flex-col items-end gap-1 rounded-2xl">
          {!text && quote}
          {files}
          {text && (
            <div className="relative max-w-full">
              <div
                className={clsx(
                  'user-message-bubble chat-bubble-mine max-w-full rounded-2xl rounded-tr-md px-3.5 py-2 break-words',
                  fresh && 't-bubble-in-mine',
                )}
              >
                {quote}
                {body}
              </div>
              {actions}
            </div>
          )}
          {chips}
          {answered}
        </div>
        <div className="w-[33px] shrink-0">
          {first && (
            <Avatar
              src={trustedAvatarURL(sender.avatarURL)}
              name={sender.displayName}
              size={33}
              className="rounded-full ring-1 ring-black/5 dark:ring-white/10"
            />
          )}
        </div>
      </div>,
    )

  const triggers = agentId && metadata.createdTriggers && (
    <CreatedTriggersLine
      bot={agentId}
      name={sender.displayName}
      triggers={metadata.createdTriggers}
    />
  )

  return attached.wrap(
    <>
      <div className="group/post flex w-full items-start gap-2.5 [container-type:inline-size]">
        <div className="w-[33px] shrink-0">
          {first &&
            (agentId ? (
              // An agent's face and name open its Bot details.
              open ? (
                <button type="button" tabIndex={-1} onClick={open} className="rounded-full">
                  <AgentAvatar agentId={agentId} provider={sender.agentRuntime} size={33} />
                </button>
              ) : (
                <AgentAvatar agentId={agentId} provider={sender.agentRuntime} size={33} />
              )
            ) : (
              <Avatar
                src={trustedAvatarURL(sender.avatarURL)}
                name={sender.displayName}
                size={33}
                className="rounded-full ring-1 ring-black/5 dark:ring-white/10"
              />
            ))}
        </div>
        <div
          {...post}
          className={clsx(
            'flex min-w-0 max-w-[85%] flex-col items-start gap-1 rounded-2xl',
            wide && 'w-full',
          )}
        >
          {first && (
            <div className="flex max-w-full items-center gap-2 px-1 text-xs leading-4">
              {open ? (
                <button
                  type="button"
                  title={t('Bot details')}
                  onClick={open}
                  className="truncate font-medium text-secondary hover:underline"
                >
                  {sender.displayName}
                </button>
              ) : (
                <span className="truncate font-medium text-secondary">{sender.displayName}</span>
              )}
            </div>
          )}
          {!text && quote}
          {files}
          {text && (
            <div className={clsx('relative max-w-full', wide && 'w-full')}>
              <AgentBubbles segments={segments} quote={quote} fresh={fresh} wide={wide}>
                {tabled ? render : body}
              </AgentBubbles>
              {actions}
            </div>
          )}
          {shown({ ...posted, uploads: [] })}
          {links.onOpenEntity && refs.length > 0 && (
            <EntityTray teamId={teamId} refs={refs} onOpen={links.onOpenEntity} />
          )}
          {chips}
          {answered}
        </div>
        {text ? room : actions}
      </div>
      {triggers}
    </>,
  )
}

/** The selected text, when part of the selection is inside `post`; one that only touches it is not. */
function selectedIn(post: Element): string {
  const selection = window.getSelection()

  if (!selection || selection.isCollapsed) return ''
  const selected = selection.getRangeAt(0)
  const inPost = document.createRange()

  inPost.selectNodeContents(post)
  if (selected.compareBoundaryPoints(Range.START_TO_START, inPost) > 0)
    inPost.setStart(selected.startContainer, selected.startOffset)
  if (selected.compareBoundaryPoints(Range.END_TO_END, inPost) < 0)
    inPost.setEnd(selected.endContainer, selected.endOffset)

  return inPost.toString().trim() ? selection.toString() : ''
}
