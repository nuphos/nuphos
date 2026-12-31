import { memo, useContext } from 'react'

import { t } from '../../../i18n'
import { normalizeRecallFirstOrder, recallLeadCount } from '../../../lib/agentMessagePartOrder'
import { ReactionChips } from '../../reactions/MessageReactions'
import { MessageResponse } from '../MessageResponse'
import { isPlanProposalToolName } from '../planReference'

import { liveActivityIndices } from './activity'
import { toolAnchorIds } from './chatTarget'
import { renderCardToolPart } from './cardToolParts'
import { ConnectCardContext } from './connectCardContext'
import { MemoryIngestPartView } from './MemoryIngestPartView'
import { MemoryProvenancePartView } from './MemoryProvenancePartView'
import { AssistantMessageActions } from './messageActions'
import { DownloadGroups } from './DownloadGroups'
import { withoutQuestionRows } from './openQuestionParts'
import { CollapsedWorkView, PlanBookkeepingPart, ThinkingPartView } from './partChrome'
import { isHiddenMemoryIngestPart } from './parts'
import { renderPartRange, renderSelectedParts, withApprovalNotice } from './renderPartRange'
import { steeringMessage } from './steering'
import { stoppedTurnCalls, withoutNoResponsePlaceholder } from './stoppedTurn'
import { StoppedTurnEnding } from './StoppedTurnEnding'
import { assistantPartKey, lastVisiblePartIndex, turnWorkSeconds } from './streamText'
import { AssistantPlanPart } from './toolParts'
import { ToolPartView } from './ToolPartView'
import { foldedTurnLayout, turnDisplayParts } from './toolRuns'
import { turnFoldSplitIndex } from './turnFold'
import { TurnInterruptedPartView } from './TurnInterruptedPartView'
import { TurnLinkChips } from './TurnLinkChips'
import { useAgentLinks } from './useAgentLinks'
import { UserMessage } from './UserMessage'

import type { Message, MessageRating } from './model'
import type { ReactionTarget } from '../../reactions/reactionStore'
import type { Part, TextPart } from './parts'
import type { RenderPartOptions } from './renderPartRange'
import type { ActivePlanCanAct } from './toolParts'
import type { FileTransferGroup } from '../../../types'
import type { ReactNode } from 'react'

// Historical message identity stays stable across the streaming clock tick.
export const AssistantMessage = memo(
  ({
    message,
    teamId,
    sessionId,
    currentUrl,
    streaming,
    now,
    downloadGroups,
    prevCreatedAt,
    isLatestReply = false,
    activePlanCanAct,
    canActOnPlans = false,
    canReplyToQuestions = false,
    isTeamAdmin = false,
    onOpenNuphosLink,
    onMessageFeedback,
    onRequestFeedbackComment,
    activityHistory = false,
    reactTo,
  }: {
    message: Message
    /** Where the viewer reacts, apart from the rating; absent where they may not. */
    reactTo?: ReactionTarget
    activityHistory?: boolean
    teamId?: string
    sessionId?: string
    currentUrl?: string
    streaming: boolean
    now: number
    /** Files this turn pushed for download (live from the store, see useTransferDownloads). */
    downloadGroups?: FileTransferGroup[]
    /** Preceding message's persisted time — the turn's start, for the fold duration. */
    prevCreatedAt?: number
    /** This is the conversation's last message (no newer user turn) — the
     *  action row stays visible without hover. */
    isLatestReply?: boolean
    /** Viewer is a team administrator — gates approving permission-grant proposals. */
    isTeamAdmin?: boolean
    /** Tab is idle (not streaming, not read-only) — cards in the transcript
     *  can be acted on, not only the latest. */
    canActOnPlans?: boolean
    /** Viewer may answer questions; replies can queue while the runtime is busy or offline. */
    canReplyToQuestions?: boolean
    activePlanCanAct?: ActivePlanCanAct | null
    onOpenNuphosLink?: (href: string, beside?: boolean) => boolean
    onMessageFeedback?: (
      sessionId: string,
      messageId: string,
      rating: MessageRating | null,
      comment?: string,
    ) => void
    onRequestFeedbackComment?: (messageId: string) => void
  }) => {
    const renderAgentLink = useAgentLinks(teamId, onOpenNuphosLink)
    const normalizedParts = normalizeRecallFirstOrder(message.parts)
    const orderedParts = withoutNoResponsePlaceholder(normalizedParts)
    const stoppedCalls = streaming ? null : stoppedTurnCalls(orderedParts, message.stoppedByUser)
    const recallLead = recallLeadCount(orderedParts)
    const streamingTailIndex = streaming ? lastVisiblePartIndex(orderedParts) : -1
    const open = useContext(ConnectCardContext)?.openQuestions
    const displayParts = withoutQuestionRows(turnDisplayParts(orderedParts, streaming), open)
    const keyCounts: Record<string, number> = {}
    // Copy the answer text, including narration kept in the activity log.
    const copyableText = orderedParts
      .filter((p): p is TextPart => p.type === 'text')
      .map((p) => p.text)
      .join('\n\n')
      .trim()
    // Fold boundary for a finished turn (see turnFoldSplitIndex).
    const collapseSplit = activityHistory
      ? -1
      : turnFoldSplitIndex(orderedParts, {
          streaming,
          endedWithoutAnswer: message.stoppedByUser === true || orderedParts !== normalizedParts,
        })
    const workSeconds =
      collapseSplit > 0
        ? (turnWorkSeconds(orderedParts) ??
          (typeof message.createdAt === 'number' &&
          typeof prevCreatedAt === 'number' &&
          message.createdAt > prevCreatedAt
            ? Math.round((message.createdAt - prevCreatedAt) / 1000)
            : null))
        : null
    const renderMessagePart = (p: Part, i: number, options?: RenderPartOptions) => {
      const partKey = assistantPartKey(p, i, keyCounts)
      const isStreamingTail = streaming && i === streamingTailIndex && p.type === 'text'

      if (p.type === 'reasoning') {
        return (
          <ThinkingPartView
            key={partKey}
            text={p.text}
            live={streaming && i === orderedParts.length - 1}
          />
        )
      }
      if (p.type === 'text') {
        return (
          <MessageResponse
            key={partKey}
            streaming={isStreamingTail}
            visualize
            teamId={teamId}
            currentUrl={currentUrl}
            onLinkClick={onOpenNuphosLink}
            renderLink={renderAgentLink}
          >
            {p.text}
          </MessageResponse>
        )
      }
      if (p.type === 'memory-ingest') {
        if (isHiddenMemoryIngestPart(p)) return null

        return <MemoryIngestPartView key={partKey} part={p} teamId={teamId} />
      }
      if (p.type === 'memory-provenance') {
        return <MemoryProvenancePartView key={partKey} part={p} teamId={teamId} />
      }
      if (p.type === 'data-steering') {
        return (
          <UserMessage
            key={partKey}
            message={steeringMessage(p.data)}
            teamId={teamId}
            onOpenNuphosLink={onOpenNuphosLink}
          />
        )
      }
      if (p.type === 'turn-interrupted') {
        return <TurnInterruptedPartView key={partKey} part={p} />
      }
      // Plan bookkeeping only shows a shimmer while in flight; the card reads the stored plan.
      if (p.type === 'tool' && (p.toolName === 'plan_update' || p.toolName === 'plan_get')) {
        return <PlanBookkeepingPart key={partKey} part={p} now={now} />
      }
      // Skill setup output does not render as a tool row.
      if (p.type === 'tool' && p.toolName !== 'skill') {
        const card = renderCardToolPart(p, partKey, {
          teamId,
          sessionId,
          onOpen: onOpenNuphosLink,
          now,
          canReply: canReplyToQuestions,
          canApprove: isTeamAdmin && canActOnPlans,
        })

        if (card) return card
        if (isPlanProposalToolName(p.toolName) || p.toolName === 'plan') {
          return (
            <AssistantPlanPart
              key={partKey}
              part={p}
              now={now}
              teamId={teamId}
              streaming={streaming}
              activePlanCanAct={activePlanCanAct}
            />
          )
        }

        return (
          <ToolPartView key={partKey} part={p} now={now} initiallyOpen={options?.initiallyOpen} />
        )
      }

      return null
    }
    const renderRange = (from: number, to: number) =>
      renderPartRange(displayParts, from, to, renderMessagePart, now)
    const folded = collapseSplit > recallLead
    const { planIndices, foldHasWork } = folded
      ? foldedTurnLayout(displayParts, recallLead, collapseSplit)
      : { planIndices: [], foldHasWork: false }
    const liftedPlans = new Set(planIndices)
    const renderFoldPart = (p: Part, i: number, options?: RenderPartOptions) =>
      liftedPlans.has(i) ? null : renderMessagePart(p, i, options)
    const liveHistory =
      streaming && !activityHistory ? liveActivityIndices(displayParts) : new Set<number>()
    const liveIndices = displayParts.map((_, index) => index).slice(recallLead)
    const livePast = liveIndices.filter((index) => liveHistory.has(index))
    const liveCurrent = liveIndices.filter((index) => !liveHistory.has(index))
    // One keyed list in every state, so a card lifted out of the fold keeps what was typed in it.
    const body: ReactNode[] = renderRange(0, recallLead)

    if (liveHistory.size > 0) {
      body.push(
        <CollapsedWorkView
          key="activity"
          seconds={null}
          label={t('Activity')}
          toolCallIds={toolAnchorIds(displayParts.filter((_, index) => liveHistory.has(index)))}
        >
          {() => renderSelectedParts(displayParts, livePast, renderMessagePart, now)}
        </CollapsedWorkView>,
        ...renderSelectedParts(displayParts, liveCurrent, renderMessagePart, now),
      )
    } else {
      if (foldHasWork)
        body.push(
          <CollapsedWorkView
            key="fold"
            seconds={workSeconds}
            toolCallIds={toolAnchorIds(displayParts.slice(recallLead, collapseSplit))}
          >
            {() => renderPartRange(displayParts, recallLead, collapseSplit, renderFoldPart, now)}
          </CollapsedWorkView>,
        )
      body.push(...renderRange(folded ? collapseSplit : recallLead, orderedParts.length))
    }
    if (teamId && downloadGroups)
      body.push(<DownloadGroups key="downloads" groups={downloadGroups} teamId={teamId} />)
    // Mid-turn recall belongs beside what the agent learned.
    for (const p of orderedParts)
      if (p.type === 'memory-provenance')
        body.push(
          <MemoryProvenancePartView
            key={`${p.id}:lookedUp`}
            part={p}
            teamId={teamId}
            section="lookedUp"
          />,
        )
    body.push(...planIndices.map((i) => renderMessagePart(displayParts[i], i)))

    return (
      <div className="group/message space-y-2">
        {withApprovalNotice(body, orderedParts)}
        {!streaming && (
          <TurnLinkChips parts={orderedParts} teamId={teamId} onOpen={onOpenNuphosLink} />
        )}
        {stoppedCalls !== null && <StoppedTurnEnding calls={stoppedCalls} />}
        {!streaming && <ReactionChips target={reactTo} message={message} />}
        {!streaming && copyableText && (
          <AssistantMessageActions
            reactTo={reactTo && { target: reactTo, message }}
            text={copyableText}
            messageKey={message.id}
            createdAt={message.createdAt}
            feedback={message.feedback}
            alwaysVisible={isLatestReply}
            onSelectRating={
              sessionId && onMessageFeedback
                ? (rating) => {
                    onMessageFeedback(sessionId, message.id, rating)
                    if (rating === 'down') onRequestFeedbackComment?.(message.id)
                  }
                : undefined
            }
          />
        )}
      </div>
    )
  },
)
