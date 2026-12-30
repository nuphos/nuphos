import { Inbox } from 'lucide-react'
import { useCallback, useEffect } from 'react'

import { EmptyState } from '../components/EmptyState'
import { useAgentSessions } from '../components/sidebar/agentSessions'
import { toast } from '../components/ui/toast'
import { useWorkspaceTab } from '../hooks/useWorkspaceTab'
import { t } from '../i18n'

import { ChannelMentions } from './inbox/ChannelMentions'
import { DecisionCard } from './inbox/DecisionCard'
import { isToolApprovalRow, openQuestion, shownQuestions } from './inbox/inboxItems'
import {
  selectInboxQuestion,
  useDismissAllAsking,
  useInboxSearch,
  useInboxSelection,
} from './inbox/inboxSelection'
import { openListed, openMention } from './inbox/openListed'
import { useChannelMentions } from './inbox/useChannelMentions'
import { snoozeQuestion } from './inbox/dismissQuestion'
import { replyInInbox } from './inbox/useInbox'
import { ToolApprovalCard } from './inbox/ToolApprovalCard'
import { useInboxQuestions } from './inbox/useInboxQuestions'

import type { InboxQuestion } from './inbox/inboxItems'
import type { InboxReply } from './inbox/useInbox'
import type { JournalChatTarget } from '../lib/journalEvent'

type Props = {
  teamId: string
  refreshKey: number
  onCount?: (n: number) => void
  onLoading?: (loading: boolean) => void
  onOpenConversation: (sessionId: string, locate?: JournalChatTarget) => void
}

/**
 * Teammates asking to use the viewer's own computer and the messages that @mention them,
 * above one open question at a time, the one the sidebar's Inbox list opens:
 * only the matches of the search above that list.
 * Answering or dismissing it opens the next and wakes the agent that asked at once.
 * Snooze sets it aside until a time. ↑ ↓ move between them. Who asked opens from the question's source line, where the sidebar lists it.
 */
export function InboxView({ teamId, refreshKey, onCount, onLoading, onOpenConversation }: Props) {
  const { isActive } = useWorkspaceTab()
  const asking = useDismissAllAsking(teamId)
  // Keys rest while the sidebar's "Dismiss all" asks first.
  const keys = isActive && !asking
  const all = useInboxQuestions(teamId, refreshKey)
  const selected = useInboxSelection(teamId)
  // An invite is only announced, never listed.
  const mentions = useChannelMentions(teamId)?.filter((mention) => !mention.invited) ?? []
  const { data: conversations } = useAgentSessions(teamId)
  const search = useInboxSearch(teamId)
  const rows = all ? shownQuestions(all, search) : undefined
  const open = rows ? openQuestion(rows, selected) : undefined
  const openId = open?.request.id
  const at = open && rows ? rows.indexOf(open) : -1

  // What opens stays open: a question listed later never takes its place.
  useEffect(() => {
    if (openId) selectInboxQuestion(teamId, openId)
  }, [teamId, openId])
  useEffect(() => onLoading?.(all === null), [all, onLoading])
  useEffect(() => onCount?.(all?.length ?? 0), [all?.length, onCount])

  const move = useCallback(
    (row: InboxQuestion | undefined) => {
      if (row) selectInboxQuestion(teamId, row.request.id)
    },
    [teamId],
  )

  // ↑ and ↓ open the question above or below, unless a field has the caret.
  useEffect(() => {
    if (!keys || !rows) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null

      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? ''))
        return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      const index = at + (event.key === 'ArrowDown' ? 1 : -1)
      const next = index >= 0 ? rows.at(index) : undefined

      if (!next) return
      event.preventDefault()
      move(next)
    }

    window.addEventListener('keydown', onKeyDown)

    return () => window.removeEventListener('keydown', onKeyDown)
  }, [keys, rows, at, move])

  const answer = (row: InboxQuestion, reply: InboxReply) => {
    // The answered question leaves the list, and the one that takes its place opens.
    const dismissed = 'dismissed' in reply

    move(rows?.at(at + 1) ?? rows?.at(at - 1))
    replyInInbox(teamId, row.conversation.sessionId, row.request.id, reply, (reason) =>
      toast.error(
        dismissed ? t('Could not dismiss question') : t('Could not send your answer'),
        reason,
      ),
    )
  }

  const caughtUp = all?.length === 0 && mentions.length === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChannelMentions
        teamId={teamId}
        mentions={mentions}
        onOpen={(mention, reply) => {
          const avatar = conversations?.find((row) => row.sessionId === mention.channelId)?.avatar

          openMention(teamId, mention, onOpenConversation, { avatar, reply })
        }}
      />
      {caughtUp && (
        <EmptyState
          icon={Inbox}
          title={t("You're all caught up")}
          description={t(
            'When a Bot or task needs you to decide something, it shows up here. Answer it there and it leaves the Inbox.',
          )}
        />
      )}
      {open && isToolApprovalRow(open) && (
        <ToolApprovalCard
          key={open.request.id}
          teamId={teamId}
          row={open}
          onOpenSource={(source) => openListed(teamId, source, onOpenConversation)}
        />
      )}
      {open && !isToolApprovalRow(open) && (
        <DecisionCard
          key={open.request.id}
          teamId={teamId}
          conversation={open.conversation}
          bot={open.bot}
          request={open.request}
          keys={keys}
          onAnswer={(reply) => answer(open, reply)}
          onSnooze={(until) => {
            // The snoozed question leaves the list, and its neighbour opens, as after an answer.
            move(rows?.at(at + 1) ?? rows?.at(at - 1))
            void snoozeQuestion(teamId, open.conversation.sessionId, open.request.id, until)
          }}
          onDismiss={(reason) => answer(open, { dismissed: true, reason: reason || undefined })}
          onOpenSource={(source) => openListed(teamId, source, onOpenConversation)}
        />
      )}
    </div>
  )
}
