import { useQuery } from '@tanstack/react-query'
import { Loader2, MessageSquare, Users } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { botGuestChatQuery, botGuestChatsQuery } from '../../lib/query/team'
import { SummaryRow, SummarySection } from '../agent/summary/ChatSummaryRows'
import { Modal } from '../Modal'

import type { BotGuestChat } from '../../api/bot-directory-types'

/** A chat's line: its name when it is a group chat, else the teammate who talks to the Bot. */
const chatLabel = (chat: BotGuestChat) => (chat.group && chat.title ? chat.title : chat.user.name)

/** One of those chats as the Bot saw it: read-only, the owner can look but never write. */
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
    <Modal open title={chatLabel(chat)} description={t('Read only')} width={560} onClose={onClose}>
      <div className="flex max-h-[60vh] flex-col gap-3 overflow-auto px-5 pb-5 pt-4">
        {isPending && <Loader2 aria-label={t('Loading…')} className="size-4 animate-spin" />}
        {messages?.length === 0 && (
          <p className="text-[13px] text-tertiary">{t('No messages yet')}</p>
        )}
        {messages?.map((message) => (
          <div key={message.index} className="text-[13px]">
            <div className="text-[12px] font-medium text-secondary">
              {message.sender?.name ?? t('Unknown')}
            </div>
            <p className="whitespace-pre-wrap break-words text-main">{message.text}</p>
          </div>
        ))}
      </div>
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
            chat.group ? (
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
