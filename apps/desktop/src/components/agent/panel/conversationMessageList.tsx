import { AlarmClock, Loader2 } from 'lucide-react'
import { Fragment, useMemo } from 'react'

import { t } from '../../../i18n'
import { runtimeAllows, runtimeIsExecuting } from '../../../lib/runtimeExecution'
import { VoiceTranscriptNotice } from '../../live-voice/VoiceTranscriptNotice'
import { useReactionTarget } from '../../reactions/useReactionTarget'
import { useReportVisibleError } from '../../VisibleErrorReporter'
import {
  useOpenRequestedArtifact,
  usePublishSessionArtifacts,
} from '../artifacts/useSessionArtifacts'

import { conversationActivity } from './activity'
import { AssistantMessage } from './AssistantMessage'
import { toolAnchorIds } from './chatTarget'
import { CardConversationContext } from './connectCardContext'
import { DecisionCardsProvider } from './DecisionCardsProvider'
import { AgentHomeAnimation } from './homeAnimation'
import { OpenQuestionCards } from './OpenQuestionCards'
import { CollapsedWorkView, LoadingText } from './partChrome'
import { collapseRepeatedFailures } from './repeatedFailures'
import { DEFERRED_MESSAGE_STYLE } from './status'
import { TabSignInCard } from './TabSignInCard'
import { MovingSessionLine, TimelineEventLine } from './TimelineEventLine'
import { placeTimelineEvents } from './timelineEvents'
import { isShownMessage } from './turnBoundaries'
import { UserMessage } from './UserMessage'
import { useSessionDesktops } from './useSessionDesktops'
import { useTransferDownloads } from './useTransferDownloads'

import type { ConversationProps } from './conversationProps'
import type { Message } from './model'

function MessageList({
  tab,
  teamId,
  currentUrl,
  lastMsg,
  now,
  statusLabel,
  sendingFeedback = false,
  hasEarlier,
  captureEarlierAnchor,
  onLoadEarlier,
  activePlanCanAct,
  onOpenNuphosLink,
  onOpenAgentSettings,
  onEditMessage,
  isTeamAdmin,
  onMessageFeedback,
  onRequestFeedbackComment,
  voiceTranscriptHeld = false,
}: Omit<
  ConversationProps,
  'sidebar' | 'composer' | 'visible' | 'onDockToSidebar' | 'callActive'
> & {
  lastMsg: Message | undefined
  now: number
  sendingFeedback?: boolean
  statusLabel: string | null
  hasEarlier: boolean
  captureEarlierAnchor: () => void
  isTeamAdmin: boolean
  onRequestFeedbackComment: (messageId: string) => void
}) {
  useReportVisibleError(tab.error, 'agent_conversation_error')
  useSessionDesktops(tab, teamId)
  usePublishSessionArtifacts(tab.sessionId, tab.messages)
  useOpenRequestedArtifact(tab.sessionId, teamId, onOpenNuphosLink)
  const downloadsByMessage = useTransferDownloads(tab, teamId, hasEarlier)
  // Whoever may reply may react, to any message (the rating stays the owner's).
  const reactTo = useReactionTarget(teamId, tab.sessionId, !tab.readOnly)
  const messages = useMemo(() => collapseRepeatedFailures(tab.messages), [tab.messages])
  const timeline = placeTimelineEvents(messages, tab.timelineEvents, hasEarlier)
  // Events newer than the moment this session was opened animate in; the ones
  // it opened with do not.
  const openedAt = tab.openedAt ?? 0

  const protectedIds = new Set(
    [...downloadsByMessage].filter(([, groups]) => groups.length > 0).map(([id]) => id),
  )
  const boundaryIds = new Set(
    [...timeline.before].filter(([, events]) => events.length > 0).map(([id]) => id),
  )
  const activity = conversationActivity(messages, protectedIds, boundaryIds)
  const renderAssistant = (
    m: Message,
    isLast: boolean,
    isStreamingMessage: boolean,
    prevCreatedAt?: number,
    history = false,
  ) => (
    <div
      key={m.id}
      data-message-id={m.id}
      className="transition-shadow"
      style={isLast ? undefined : DEFERRED_MESSAGE_STYLE}
    >
      {m.turnOrigin === 'autonomous' && !activity.before.has(m.id) && (
        <div className="mb-4 flex items-center gap-2 text-[11.5px] text-tertiary">
          <AlarmClock className="h-3.5 w-3.5" />
          <span className="whitespace-nowrap">{t('Resumed automatically')}</span>
          <div className="h-px flex-1 bg-border/60" />
        </div>
      )}
      <AssistantMessage
        message={m}
        activityHistory={history}
        teamId={teamId}
        sessionId={tab.sessionId}
        currentUrl={currentUrl}
        streaming={isStreamingMessage}
        now={isStreamingMessage ? now : 0}
        downloadGroups={downloadsByMessage.get(m.id)}
        prevCreatedAt={m.turnOrigin === 'autonomous' ? undefined : prevCreatedAt}
        isLatestReply={isLast}
        activePlanCanAct={activePlanCanAct ?? null}
        canReplyToQuestions={!tab.readOnly}
        canActOnPlans={
          (runtimeAllows(tab.runtimeState, 'send') || runtimeAllows(tab.runtimeState, 'reply')) &&
          !tab.readOnly
        }
        isTeamAdmin={isTeamAdmin}
        onOpenNuphosLink={onOpenNuphosLink}
        // Feedback is owner-only (backend 403s otherwise); read-only
        // team views get copy + time but no vote buttons.
        onMessageFeedback={tab.readOnly || tab.foreign ? undefined : onMessageFeedback}
        onRequestFeedbackComment={onRequestFeedbackComment}
        reactTo={isStreamingMessage ? undefined : reactTo}
      />
    </div>
  )

  return (
    // The composer's inner padding, so messages stay inside its edges.
    <div className="flex flex-col gap-4 px-3">
      {hasEarlier && (
        <div
          // Read by SessionFindBar: part of the conversation is not in the DOM.
          data-earlier-messages
          className="flex items-center justify-center gap-2 py-1 text-[11.5px] text-tertiary"
        >
          {tab.loadingEarlier ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin" />
              {t('Loading earlier messages…')}
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                captureEarlierAnchor()
                onLoadEarlier?.()
              }}
              className="hover:text-main transition-colors"
            >
              {t('Load earlier messages')}
            </button>
          )}
        </div>
      )}
      {messages.length === 0 && !voiceTranscriptHeld ? (
        <div className="flex min-h-[30vh] items-end">
          <AgentHomeAnimation />
        </div>
      ) : (
        messages.map((m, mi) => {
          if (activity.hidden.has(m.id) || !isShownMessage(m)) return null
          const isLast = m.id === lastMsg?.id
          // Turn start for the "Worked for Xs" fold: the preceding user
          // message's persisted time.
          const prevCreatedAt = messages[mi - 1]?.createdAt
          // Only the last message can be streaming, and only a running tool
          // reads `now` — so historical messages get a frozen `now`, keeping
          // their memoized render stable across the 1s streaming tick.
          const isStreamingMessage = runtimeIsExecuting(tab.runtimeState) && isLast
          // Defer paint on everything but the last message (see
          // DEFERRED_MESSAGE_STYLE) so a growing/streaming tail stays live.
          const wrapperStyle = isLast ? undefined : DEFERRED_MESSAGE_STYLE

          const message =
            m.role === 'user' ? (
              <div
                key={m.id}
                data-message-id={m.id}
                className="mt-4 transition-shadow first:mt-0" // A new turn: the room goes above it.
                style={wrapperStyle}
              >
                <UserMessage
                  message={m}
                  teamId={teamId}
                  onOpenNuphosLink={onOpenNuphosLink}
                  onEdit={onEditMessage?.allowed(m) ? onEditMessage.edit : undefined}
                  reactTo={reactTo}
                />
              </div>
            ) : (
              renderAssistant(m, isLast, isStreamingMessage, prevCreatedAt)
            )

          return (
            <Fragment key={activity.before.get(m.id)?.[0].id ?? m.id}>
              {timeline.before.get(m.id)?.map((event) => (
                <TimelineEventLine
                  key={`${event.at}-${event.text}`}
                  event={event}
                  reveal={Date.parse(event.at) > openedAt}
                  teamId={teamId}
                  onOpenNuphosLink={onOpenNuphosLink}
                />
              ))}
              {activity.before.has(m.id) && (
                <CollapsedWorkView
                  seconds={null}
                  label={t('Activity')}
                  messageIds={activity.before.get(m.id)?.map((entry) => entry.id)}
                  toolCallIds={toolAnchorIds(
                    activity.before.get(m.id)?.flatMap((entry) => entry.parts) ?? [],
                  )}
                >
                  {() =>
                    activity.before
                      .get(m.id)
                      ?.map((entry) => renderAssistant(entry, false, false, undefined, true))
                  }
                </CollapsedWorkView>
              )}
              {message}
            </Fragment>
          )
        })
      )}
      {timeline.trailing.map((event) => (
        <TimelineEventLine
          key={`${event.at}-${event.text}`}
          event={event}
          reveal={Date.parse(event.at) > openedAt}
          teamId={teamId}
          onOpenNuphosLink={onOpenNuphosLink}
        />
      ))}
      {voiceTranscriptHeld && <VoiceTranscriptNotice />}
      <OpenQuestionCards tab={tab} now={now} />
      {tab.movingTo && <MovingSessionLine label={tab.movingTo} />}
      {statusLabel && !tab.agentSetupRequired && (
        <div className="text-[13.5px] flex items-center gap-2">
          {sendingFeedback ? (
            <span role="status" className="text-tertiary">
              {statusLabel}
            </span>
          ) : runtimeIsExecuting(tab.runtimeState) ? (
            <LoadingText>{statusLabel}</LoadingText>
          ) : (
            <span role="status">{statusLabel}</span>
          )}
        </div>
      )}
      <TabSignInCard
        tab={tab}
        teamId={teamId}
        statusLabel={statusLabel}
        isTeamAdmin={isTeamAdmin}
        onOpenAgentSettings={onOpenAgentSettings}
      />
      {tab.error && (
        <div className="text-[13px] text-error bg-error/10 border border-error/20 rounded-md px-3 py-2">
          {tab.error}
        </div>
      )}
      <div className="h-px" />
    </div>
  )
}

/** The transcript; each choice card reads its answer from the replies after it. */
export function ConversationMessageList(props: Parameters<typeof MessageList>[0]) {
  const { teamId } = props
  const { sessionId, title: name } = props.tab
  const conversation = useMemo(
    () => (teamId && sessionId ? { teamId, sessionId, name } : null),
    [teamId, sessionId, name],
  )

  return (
    <DecisionCardsProvider
      messages={props.allMessages ?? props.tab.messages}
      waiting={props.tab.waitingAnswers}
    >
      <CardConversationContext.Provider value={conversation}>
        <MessageList {...props} />
      </CardConversationContext.Provider>
    </DecisionCardsProvider>
  )
}
