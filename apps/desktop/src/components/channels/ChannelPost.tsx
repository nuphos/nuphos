import clsx from 'clsx'
import { AlarmClock, Inbox } from 'lucide-react'
import { Fragment } from 'react'

import { locale, t } from '../../i18n'
import { showBotTrigger } from '../../lib/botDetailsPanel'
import { trustedAvatarURL } from '../../lib/avatarUrl'
import { AgentAvatar } from '../agent/AgentAvatar'
import { MessageResponse } from '../agent/MessageResponse'
import { linkMentions } from '../agent/panel/messageMentionText'
import { parseMessageMetadata } from '../agent/panel/messageMetadata'
import { ReplyQuote } from '../agent/panel/ReplyQuote'
import { fill } from '../agent/panel/timelineFill'
import { Rule } from '../agent/panel/timelineParts'
import { hasVisualizeFence } from '../agent/visualize/visualizeSandbox'
import { Avatar } from '../Avatar'

import { ChannelFiles } from './ChannelFiles'
import { isChannelRecord, speaksInChannel } from './channelSpeakers'
import { textOf } from './channelReply'
import { exactTime } from './chatTime'
import { channelFiles } from './postFiles'
import { ReplyButton } from './ReplyButton'

import type { AgentMessageMention, AgentPersistedMessage } from '../../api'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'

export type Links = {
  renderLink: (href: string, children: ReactNode) => ReactNode
  onLinkClick?: (href: string, beside?: boolean) => boolean
  /** The chat: its files load through it, so every member sees them. */
  channelId: string
  /** The chat's agents, named as a post's `@Name` addresses them. */
  agentMentions?: AgentMessageMention[]
}

/**
 * One post: yours on the right in a bubble a shade apart, everyone else's on
 * the left in one filled bubble, agent or person alike. The first post of a run carries the avatar and name; an agent's open its session.
 */
export function ChannelMessage({
  message,
  at,
  first,
  fresh,
  ownAgent,
  viewerId,
  teamId,
  links,
  onOpenSession,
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
  /** The viewer's own agent: its face and name open its session. */
  ownAgent: boolean
  viewerId: string
  teamId: string
  /** The same link handling as a conversation's messages: Nuphos links open in the app. */
  links: Links
  onOpenSession: (sessionId: string) => void
  /** Right-click: the post's menu, unless text is selected to copy. */
  onMenu?: (event: ReactMouseEvent) => void
  /** Replies to the post from the button beside it on hover; absent where the viewer cannot. */
  onReply?: () => void
  /** The last post of an answer given in the Inbox: it says so beneath. */
  answeredInInbox?: boolean
}) {
  const metadata = parseMessageMetadata(message.metadata)
  const text = textOf(message)
  const posted = channelFiles(message)

  // What Nuphos records in the chat (an answer, a new owner): a muted line, never a person's post.
  if (metadata && isChannelRecord(metadata.sender) && text) return <DecisionRecord text={text} />
  // A channel shows people and agents only; any other sender is not a post.
  if (!metadata || !speaksInChannel(metadata.sender) || (!text && !posted.any)) return null
  const { sender } = metadata
  const agentId = sender.type === 'agent' ? (metadata.sourceSessionId ?? sender.id) : null
  const open = agentId && ownAgent ? () => onOpenSession(agentId) : null
  // A live visualization takes the column's full width, as wide as the longest
  // text bubble, instead of shrinking the bubble to its words.
  const wide = Boolean(agentId) && hasVisualizeFence(text)
  const body = (
    <MessageResponse
      teamId={teamId}
      className="[&_p]:whitespace-pre-wrap"
      // An agent's ```nuphos-visualize runs live, as in its own conversation; a person's stays code.
      visualize={Boolean(agentId)}
      renderLink={links.renderLink}
      onLinkClick={links.onLinkClick}
    >
      {/* People last, so a person keeps a name an agent shares. */}
      {linkMentions(text, [...(links.agentMentions ?? []), ...(metadata.mentions ?? [])])}
    </MessageResponse>
  )

  const mine = !agentId && sender.id === viewerId
  // A person's files show above their words and an agent's below, as in a conversation.
  const shown = (files: typeof posted) => (
    <ChannelFiles files={files} teamId={teamId} channelId={links.channelId} mine={mine} />
  )
  const files = shown({ ...posted, downloads: [] })
  // In the bubble it replies with; above a reply of files alone.
  const quote = metadata.replyTo && (
    <ReplyQuote reply={metadata.replyTo} mine={mine && Boolean(text)} standalone={!text} />
  )
  const answered = answeredInInbox && (
    <span className="flex items-center gap-1 px-1 text-[11px] leading-4 text-tertiary">
      <Inbox size={11} aria-hidden />
      {t('Answered in Inbox')}
    </span>
  )
  const post = {
    'data-post-id': message.id,
    title: exactTime(at),
    onContextMenu: (event: ReactMouseEvent) => {
      if (!onMenu || !window.getSelection()?.isCollapsed) return
      event.preventDefault()
      onMenu(event)
    },
  }

  if (mine)
    return (
      <div className="group/post flex w-full items-start justify-end gap-2.5 [container-type:inline-size]">
        {/* With text the button rides the bubble; this keeps its room in the row. */}
        {onReply && (text ? <div className="w-7 shrink-0" /> : <ReplyButton onReply={onReply} />)}
        <div {...post} className="flex min-w-0 max-w-[85%] flex-col items-end gap-1 rounded-2xl">
          {!text && quote}
          {files}
          {text && (
            // The reply button rides the bubble, so it stays at the middle of its height.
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
              {onReply && <ReplyButton onReply={onReply} side="left" />}
            </div>
          )}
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
      </div>
    )

  const triggers = agentId && metadata.createdTriggers && (
    <CreatedTriggersLine
      bot={agentId}
      name={sender.displayName}
      triggers={metadata.createdTriggers}
    />
  )

  return (
    <>
      <div className="group/post flex w-full items-start gap-2.5 [container-type:inline-size]">
        <div className="w-[33px] shrink-0">
          {first &&
            (agentId ? (
              // Your own agent's face and name open its session.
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
                  title={t('Open session')}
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
              <div
                className={clsx(
                  'max-w-full rounded-2xl rounded-tl-md bg-state-selected px-3.5 py-2 break-words',
                  wide && 'w-full',
                  fresh && 't-bubble-in',
                )}
              >
                {quote}
                {body}
              </div>
              {onReply && <ReplyButton onReply={onReply} side="right" />}
            </div>
          )}
          {shown({ ...posted, uploads: [] })}
          {answered}
        </div>
        {onReply && (text ? <div className="w-7 shrink-0" /> : <ReplyButton onReply={onReply} />)}
      </div>
      {triggers}
    </>
  )
}

/**
 * "Release Notes created ⏰ weekly-draft · Off until you turn them on": the Triggers a Bot
 * was set up with, as a line between posts. A name opens Bot details at that Trigger.
 */
function CreatedTriggersLine({
  bot,
  name,
  triggers,
}: {
  bot: string
  name: string
  triggers: { id: string; name: string }[]
}) {
  const names = triggers.map((trigger) => (
    <button
      key={trigger.id}
      type="button"
      onClick={() => showBotTrigger(bot, trigger.id)}
      className="inline-flex min-w-0 items-center gap-1 rounded font-medium text-secondary hover:text-main hover:underline"
    >
      <AlarmClock size={12} aria-hidden className="shrink-0" />
      <span className="truncate">{trigger.name}</span>
    </button>
  ))
  const listed = new Intl.ListFormat(locale, { type: 'conjunction' })
    .formatToParts(names.map((_, index) => String(index)))
    .map((part, index) => (
      <Fragment key={index}>
        {part.type === 'element' ? names[Number(part.value)] : part.value}
      </Fragment>
    ))

  return (
    <div className="flex justify-center py-1" data-created-triggers="">
      <Rule>
        {fill(t('{bot} created {triggers}'), {
          bot: <span className="font-medium text-secondary">{name}</span>,
          triggers: listed,
        })}
        <span aria-hidden>·</span>
        <span className="truncate">{t('Off until you turn them on')}</span>
      </Rule>
    </div>
  )
}

/** "Yuanlin answered: Which regions? → us-east", one muted line per question. */
function DecisionRecord({ text }: { text: string }) {
  return (
    <div className="flex flex-col py-1 pl-11 text-[12px] text-tertiary" data-decision-record="">
      {text.split('\n').map((line, index) => (
        <span key={index}>{line}</span>
      ))}
    </div>
  )
}
