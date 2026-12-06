import { ShieldCheck } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

import { QuestionSource } from './QuestionRail'

import type { InboxQuestion } from './inboxItems'
import type { AgentConversation } from '../../api/agent-types'

/**
 * A tool call a conversation's turn waits on, as a page of the Inbox: the call's
 * title, and Approve once or Deny, sent as the conversation's own approval card does.
 * It leaves the list once the runtime drops the request.
 */
export function ToolApprovalCard({
  teamId,
  row: { conversation, bot, request },
  onOpenSource,
}: {
  teamId: string
  row: InboxQuestion
  onOpenSource: (source: AgentConversation) => void
}) {
  const [sent, setSent] = useState(false)
  const [failed, setFailed] = useState(false)
  const source = bot ?? conversation
  const decide = (decision: 'allow' | 'reject') => {
    setSent(true)
    setFailed(false)
    api
      .agentDecideToolApproval(conversation.sessionId, request.toolCallId ?? '', teamId, decision)
      .catch(() => {
        setSent(false)
        setFailed(true)
      })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <article
        data-tool-approval={request.toolCallId}
        className="mx-auto flex w-full max-w-[640px] flex-col px-6 pb-10 pt-12"
      >
        <QuestionSource
          conversation={source}
          askedAt={request.askedAt}
          onOpen={() => onOpenSource(source)}
        />
        <h1 className="mt-3 flex items-start gap-2 text-[20px] font-semibold leading-7 text-main">
          <ShieldCheck aria-hidden className="mt-1.5 size-5 shrink-0 text-warning" />
          <span className="min-w-0 break-words">{request.question}</span>
        </h1>
        {request.body && (
          <p className="mt-2 break-words text-[13px] text-secondary">{request.body}</p>
        )}
        {request.command && (
          <pre className="mt-3 overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line-control bg-surface-sheet px-3 py-2 font-mono text-[12px] text-secondary">
            {request.command}
          </pre>
        )}
        {failed && (
          <p role="alert" className="mt-2 text-[12px] text-status-danger">
            {t('Could not send your answer')}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button size="sm" type="button" disabled={sent} onClick={() => decide('allow')}>
            {t('Approve once')}
          </Button>
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={sent}
            onClick={() => decide('reject')}
          >
            {t('Deny')}
          </Button>
        </div>
      </article>
    </div>
  )
}
