import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Bot, Loader2, MessageSquare, Users } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { trustedAvatarURL } from '../../lib/avatarUrl'
import { botGuestChatQuery } from '../../lib/query/team'
import { AgentAvatar } from '../agent/AgentAvatar'
import { MessageResponse } from '../agent/MessageResponse'
import { SummaryRow, SummarySection } from '../agent/summary/ChatSummaryRows'
import { FoldedList } from '../agent/summary/FoldedList'
import { Avatar } from '../Avatar'
import { Modal } from '../Modal'

import { dateLabel, startsNewDay } from './chatTime'

import type { BotGuestChat, BotGuestMessage } from '../../api/bot-directory-types'

/** Chats listed before the rest fold behind "Show more". */
export const GUEST_CHATS_PREVIEW_COUNT = 5

/** A chat's line: the Bots when they talk to each other, its name when it is a group chat, else the teammate who talks to the Bot. */
const chatLabel = (chat: BotGuestChat) =>
  chat.botToBot ? chat.bots.join(' & ') : chat.group && chat.title ? chat.title : chat.user.name

/** When it was sent, or 0 when that is unknown. */
const sentAtMs = (sentAt: string | null) => {
  const ms = sentAt ? new Date(sentAt).getTime() : 0

  return Number.isNaN(ms) ? 0 : ms
}

/** Each post with its time, and whether its day's date goes above it. A post with no time starts no day. */
function withDays(messages: BotGuestMessage[]) {
  let previous: number | undefined

  return messages.map((message) => {
    const at = sentAtMs(message.sentAt)
    const newDay = startsNewDay(at, previous)

    if (at) previous = at

    return { message, at, newDay }
  })
}

const clock = (at: number) =>
  at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''

/**
 * One of those chats as a group chat reads: who said what, when, each with their face and a date
 * above each day's first post. Read-only, the owner can look but never write. The Bot whose panel
 * this is sits on the right, as the owner's side of it.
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
        {messages &&
          withDays(messages).map(({ message, at, newDay }) => {
            const { sender } = message
            const name = sender?.name || t('Unknown')
            const mine = sender?.id === botId

            return (
              <div key={message.index} className="flex flex-col gap-3">
                {newDay && (
                  <div className="pt-1 text-center text-[11px] text-tertiary tabular-nums">
                    {dateLabel(at)}
                  </div>
                )}
                <div className={clsx('flex items-end gap-2', mine && 'flex-row-reverse')}>
                  {sender?.type === 'agent' && sender.avatar ? (
                    <AgentAvatar
                      agentId={sender.id}
                      avatar={sender.avatar}
                      avatarBackground={sender.avatarBackground}
                      size={28}
                      showBadge={false}
                    />
                  ) : (
                    <Avatar
                      src={trustedAvatarURL(sender?.avatarURL)}
                      name={name}
                      size={28}
                      className="rounded-full ring-1 ring-black/5 dark:ring-white/10"
                    />
                  )}
                  <div
                    className={clsx(
                      'flex min-w-0 max-w-[75%] flex-col gap-0.5',
                      mine ? 'items-end' : 'items-start',
                    )}
                  >
                    <div className="flex items-center gap-1.5 text-[12px] text-tertiary">
                      <span className="font-medium text-secondary">{name}</span>
                      {sender?.type === 'agent' && (
                        <Bot className="size-3" strokeWidth={1.8} aria-hidden />
                      )}
                      <span>{clock(at)}</span>
                    </div>
                    <div
                      className={clsx(
                        'max-w-full break-words rounded-2xl px-3 py-1.5',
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
              </div>
            )
          })}
      </div>
    </Modal>
  )
}

/**
 * The chats teammates brought this Bot into without its owner, for the owner to audit (#5683).
 * The Bot's details draw it only for the owner and only when there are any; chats stay listed
 * after the Bot leaves. The newest few show; the rest fold behind "Show more".
 */
export function BotGuestChatsSection({
  teamId,
  bot,
  chats,
}: {
  teamId: string
  bot: string
  chats: BotGuestChat[]
}) {
  const [open, setOpen] = useState<BotGuestChat | null>(null)

  return (
    <SummarySection title={t('Teammates’ chats')}>
      <FoldedList
        items={chats}
        previewCount={GUEST_CHATS_PREVIEW_COUNT}
        renderRow={(chat) => (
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
        )}
      />
      {open && (
        <GuestChatDialog teamId={teamId} botId={bot} chat={open} onClose={() => setOpen(null)} />
      )}
    </SummarySection>
  )
}
