import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Bot, Loader2, MessageSquare, Users } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { botGuestChatQuery, botGuestChatsQuery } from '../../lib/query/team'
import { SummaryRow, SummarySection } from '../agent/summary/ChatSummaryRows'
import { Avatar } from '../Avatar'
import { Modal } from '../Modal'
import { Button } from '../ui/button'
import { toast } from '../ui/toast'

import type { BotGuestChat } from '../../api/bot-directory-types'

/** A chat's line: the Bots when they talk to each other, its name when it is a group chat, else the teammate who talks to the Bot. */
const chatLabel = (chat: BotGuestChat) =>
  chat.botToBot ? chat.bots.join(' & ') : chat.group && chat.title ? chat.title : chat.user.name

const clock = (sentAt: string | null) => {
  const date = sentAt ? new Date(sentAt) : null

  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : ''
}

/** The owner's words into their own Bots' chat, which both Bots read, to steer them (#7440). */
function SteerComposer({
  teamId,
  botId,
  chatId,
}: {
  teamId: string
  botId: string
  chatId: string
}) {
  const client = useQueryClient()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  // Kept until the post lands or the text changes, so a retry after a dropped answer is the same message.
  const [id, setId] = useState(() => crypto.randomUUID())

  const send = async () => {
    const body = text.trim()

    if (!body || sending) return
    setSending(true)
    try {
      await api.agentPostChannelMessage(chatId, teamId, body, id)
      setText('')
      setId(crypto.randomUUID())
      await client.invalidateQueries({ queryKey: queryKeys.botGuestChat(teamId, botId, chatId) })
    } catch (error) {
      toast.apiError(t('Could not send the message'), error)
    } finally {
      setSending(false)
    }
  }

  return (
    <form
      className="flex items-end gap-2 border-t border-subtle px-5 py-3"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <textarea
        aria-label={t('Message')}
        placeholder={t('Message')}
        rows={2}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setId(crypto.randomUUID())
        }}
        className="min-w-0 flex-1 resize-none rounded-lg border border-subtle bg-transparent px-3 py-2 text-[13px] outline-none focus:border-line-focus"
      />
      <Button type="submit" size="sm" disabled={!text.trim() || sending}>
        {t('Send')}
      </Button>
    </form>
  )
}

/**
 * One of those chats as a group chat reads: who said what, when. A teammate's chat is read-only;
 * in the Bot DM of the owner's own Bots the owner may write to steer them. The Bot whose panel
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
  const { data: messages, isPending } = useQuery({
    ...botGuestChatQuery(teamId, botId, chat.sessionId),
    // The Bots answer while it is open.
    refetchInterval: 5_000,
  })
  const steerable = chat.own && chat.botToBot

  return (
    <Modal
      open
      title={chatLabel(chat)}
      description={steerable ? undefined : t('Read only')}
      width={640}
      onClose={onClose}
    >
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
                <p
                  className={clsx(
                    'whitespace-pre-wrap break-words rounded-2xl px-3 py-1.5 text-[13px]',
                    mine ? 'bg-accent/15 text-main' : 'surface-raised bg-surface-raised text-main',
                  )}
                >
                  {message.text}
                </p>
              </div>
            </div>
          )
        })}
      </div>
      {steerable && <SteerComposer teamId={teamId} botId={botId} chatId={chat.sessionId} />}
    </Modal>
  )
}

/**
 * The chats teammates brought this Bot into without its owner, for the owner to audit (#5683).
 * Drawn only for the owner and only when there are any; chats stay listed after the Bot leaves.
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
  const { data: chats } = useQuery({ ...botGuestChatsQuery(teamId, bot), enabled: owned })
  const [open, setOpen] = useState<BotGuestChat | null>(null)

  if (!owned || !chats?.length) return null

  return (
    <SummarySection title={t('Teammates’ chats')}>
      {chats.map((chat) => (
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
      {open && (
        <GuestChatDialog teamId={teamId} botId={bot} chat={open} onClose={() => setOpen(null)} />
      )}
    </SummarySection>
  )
}
