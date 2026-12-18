import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Bot, Loader2, MessageSquare, Users } from 'lucide-react'
import { useId, useState } from 'react'

import { t } from '../../i18n'
import { botGuestChatQuery, botGuestChatsQuery } from '../../lib/query/team'
import { MessageResponse } from '../agent/MessageResponse'
import { SummaryRow, SummarySection, focusRingClass } from '../agent/summary/ChatSummaryRows'
import { Avatar } from '../Avatar'
import { Modal } from '../Modal'

import type { BotGuestChat } from '../../api/bot-directory-types'

/** Chats listed before the rest fold behind "Show more". */
export const GUEST_CHATS_PREVIEW_COUNT = 5

/** A chat's line: the Bots when they talk to each other, its name when it is a group chat, else the teammate who talks to the Bot. */
const chatLabel = (chat: BotGuestChat) =>
  chat.botToBot ? chat.bots.join(' & ') : chat.group && chat.title ? chat.title : chat.user.name

const clock = (sentAt: string | null) => {
  const date = sentAt ? new Date(sentAt) : null

  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : ''
}

/**
 * One of those chats as a group chat reads: who said what, when. Read-only, the owner can look
 * but never write. The Bot whose panel this is sits on the right, as the owner's side of it.
 */
function GuestChatDialog({
  teamId,
  botId,
  chat,
  onClose,
}: {
  teamId: string
  botId: string
  chat: BotGuestChat
  onClose: () => void
}) {
  const { data: messages, isPending } = useQuery(botGuestChatQuery(teamId, botId, chat.sessionId))

  return (
    <Modal open title={chatLabel(chat)} description={t('Read only')} width={640} onClose={onClose}>
      <div className="flex h-[65vh] flex-col gap-3 overflow-auto px-5 pb-5 pt-4">
        {isPending && <Loader2 aria-label={t('Loading…')} className="size-4 animate-spin" />}
        {messages?.length === 0 && (
          <p className="text-[13px] text-tertiary">{t('No messages yet')}</p>
        )}
        {messages?.map((message) => {
          const name = message.sender?.name || t('Unknown')
          const mine = message.sender?.id === botId

          return (
            <div
              key={message.index}
              className={clsx('flex items-end gap-2', mine && 'flex-row-reverse')}
            >
              <Avatar name={name} size={28} className="rounded-full" />
              <div
                className={clsx(
                  'flex max-w-[75%] flex-col gap-0.5',
                  mine ? 'items-end' : 'items-start',
                )}
              >
                <div className="flex items-center gap-1.5 text-[12px] text-tertiary">
                  <span className="font-medium text-secondary">{name}</span>
                  {message.sender?.type === 'agent' && (
                    <Bot className="size-3" strokeWidth={1.8} aria-hidden />
                  )}
                  <span>{clock(message.sentAt)}</span>
                </div>
                <div
                  className={clsx(
                    'break-words rounded-2xl px-3 py-1.5',
                    mine
                      ? 'bg-state-selected text-main'
                      : 'surface-raised bg-surface-raised text-main',
                  )}
                >
                  <MessageResponse teamId={teamId} className="[&_p]:whitespace-pre-wrap">
                    {message.text}
                  </MessageResponse>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

/**
 * The chats teammates brought this Bot into without its owner, for the owner to audit (#5683).
 * Drawn only for the owner and only when there are any; chats stay listed after the Bot leaves.
 * The newest few show; the rest fold behind "Show more".
 */
export function BotGuestChatsSection({
  teamId,
  bot,
  owned,
}: {
  teamId: string
  bot: string
  owned: boolean
}) {
  const id = useId()
  const { data: chats } = useQuery({ ...botGuestChatsQuery(teamId, bot), enabled: owned })
  const [open, setOpen] = useState<BotGuestChat | null>(null)
  const [expanded, setExpanded] = useState(false)

  if (!owned || !chats?.length) return null

  const hidden = chats.length - GUEST_CHATS_PREVIEW_COUNT
  const shown = expanded || hidden <= 0 ? chats : chats.slice(0, GUEST_CHATS_PREVIEW_COUNT)
  let label = t('Show less')

  if (!expanded) label = hidden === 1 ? t('Show 1 more') : t('Show {count} more', { count: hidden })

  return (
    <SummarySection title={t('Teammates’ chats')}>
      <div id={id} className="flex flex-col gap-0.5">
        {shown.map((chat) => (
          <SummaryRow
            key={chat.sessionId}
            icon={
              chat.botToBot ? (
                <Bot className="size-3.5" strokeWidth={1.8} />
              ) : chat.group ? (
                <Users className="size-3.5" strokeWidth={1.8} />
              ) : (
                <MessageSquare className="size-3.5" strokeWidth={1.8} />
              )
            }
            label={chatLabel(chat)}
            note={chat.group ? chat.user.name : undefined}
            onClick={() => setOpen(chat)}
          />
        ))}
      </div>
      {hidden > 0 && (
        <button
          type="button"
          aria-controls={id}
          aria-expanded={expanded}
          className={`-mx-1.5 mt-1 self-start rounded-md px-1.5 py-1 text-xs text-secondary hover:bg-state-hover ${focusRingClass}`}
          onClick={() => setExpanded(!expanded)}
        >
          {label}
        </button>
      )}
      {open && (
        <GuestChatDialog teamId={teamId} botId={bot} chat={open} onClose={() => setOpen(null)} />
      )}
    </SummarySection>
  )
}
