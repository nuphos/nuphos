import clsx from 'clsx'
import { PanelRightOpen } from 'lucide-react'
import { Activity, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useCurrentUser } from '../../../hooks/useCurrentUser'
import { t } from '../../../i18n'
import { useChatSwitchShown } from '../../../lib/chatSwitchTiming'
import { useLiveVoiceTranscript } from '../../live-voice/useLiveVoiceTranscript'

import { ChatColumn } from './ChatColumn'
import { useComposerOverlay } from './composerOverlay'
import { hidingRetracted } from './composerRecall'
import { FeedbackCommentDialog } from './conversationBanners'
import { isOwnMessage } from './conversationFollow'
import { ConversationMessageList } from './conversationMessageList'
import {
  hasRunningToolFor,
  lastStreamTokenFor,
  localCommandToolTokenFor,
} from './conversationStreamTokens'
import { JumpToLatestButton } from './JumpToLatestButton'
import { computeStatus } from './status'
import { isShownMessage } from './turnBoundaries'
import { TurnRail } from './TurnRail'
import { useConversationRead } from './useConversationRead'
import { useConversationScroll } from './useConversationScroll'
import { useJumpToLatest } from './useJumpToLatest'
import { useTranscriptPageKeys } from './useTranscriptPageKeys'

import type { ConversationProps } from './conversationProps'
import type { Message, Tab } from './model'

const hasPendingApproval = (message: Message) =>
  message.role === 'assistant' &&
  message.parts.some((part) => part.type === 'tool' && part.state === 'approval-requested')

export function Conversation({
  tab,
  teamId,
  currentUrl,
  sidebar = false,
  composer = null,
  visible = true,
  onDockToSidebar,
  activePlanCanAct,
  onOpenNuphosLink,
  onOpenAgentSettings,
  onEditMessage,
  isTeamAdmin = false,
  onLoadEarlier,
  onMessageFeedback,
  allMessages,
  callActive = false,
  voiceTranscriptHeld = false,
}: ConversationProps) {
  const ref = useRef<HTMLDivElement>(null)
  const shouldFollowRef = useRef(true)
  const unseenNewContentRef = useRef(false)
  const autoScrollUntilRef = useRef(0)
  const userScrollIntentVersionRef = useRef(0)
  const userLockedScrollRef = useRef(false)
  const touchStartYRef = useRef<number | null>(null)
  // Assistant message awaiting the optional thumbs-down comment. The vote is
  // already recorded when this opens; the dialog only adds detail.
  const [feedbackCommentFor, setFeedbackCommentFor] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const lastMsg = tab.messages.findLast(isShownMessage)
  const currentUserId = useCurrentUser()?.id
  const lastMsgIsOwn = isOwnMessage(lastMsg, currentUserId, tab.foreign)
  const jump = useJumpToLatest(tab.messages, lastMsg?.id)
  const room = useComposerOverlay(composer)

  // A bar opening over the end keeps a transcript that follows the latest message at its end.
  useLayoutEffect(() => {
    const el = ref.current

    if (el && shouldFollowRef.current && !userLockedScrollRef.current)
      el.scrollTop = el.scrollHeight
  }, [room])
  const localCommandToolToken = useMemo(() => localCommandToolTokenFor(lastMsg), [lastMsg])
  const hasRunningTool = useMemo(() => hasRunningToolFor(lastMsg), [lastMsg])
  const lastStreamToken = useMemo(() => lastStreamTokenFor(lastMsg), [lastMsg])
  const status = computeStatus(tab, lastMsg)
  const statusLabel = status?.label ?? null
  // Presentation only: bridge the local send and the next runtime snapshot.
  const sendingFeedback =
    !statusLabel &&
    tab.streaming &&
    lastMsg?.role === 'user' &&
    !tab.readOnly &&
    !tab.foreign &&
    !tab.error &&
    !tab.agentSetupRequired
  const idleStatusLabel = statusLabel ?? (sendingFeedback ? t('Sending…') : null)
  const displayStatusLabel = callActive ? null : idleStatusLabel
  const {
    hasEarlier,
    scrollToBottom,
    captureEarlierAnchor,
    handleScroll,
    handleWheel,
    handleTouchStart,
    handleTouchMove,
    handleUserScrollIntent,
    lockScrollToHistory,
  } = useConversationScroll({
    tab,
    lastMsg,
    lastMsgIsOwn,
    lastStreamToken,
    localCommandToolToken,
    statusLabel: displayStatusLabel,
    onLoadEarlier,
    ref,
    shouldFollowRef,
    unseenNewContentRef,
    autoScrollUntilRef,
    userScrollIntentVersionRef,
    userLockedScrollRef,
    touchStartYRef,
    setShowJumpToLatest: jump.setShow,
  })

  useConversationRead(tab.sessionId, visible)
  useChatSwitchShown(tab.sessionId, 'task', visible)
  useTranscriptPageKeys(ref, lockScrollToHistory, handleUserScrollIntent)

  useEffect(() => {
    if (!hasRunningTool) return
    const tick = () => setNow(Date.now())
    const first = window.setTimeout(tick)
    const interval = window.setInterval(tick, 1000)

    return () => {
      window.clearTimeout(first)
      window.clearInterval(interval)
    }
  }, [hasRunningTool])

  // Reserve space above the messages for the floating page-mode controls.
  const hasHeaderOverlay = Boolean(onDockToSidebar)

  return (
    <div className="relative flex-1 min-h-0">
      {hasHeaderOverlay && (
        // Opaque raised island (composer recipe) — scrolling text disappears
        // behind it instead of colliding with ghost buttons.
        <div className="surface-raised absolute right-4 top-3 z-20 flex items-center gap-0.5 rounded-lg bg-agentCanvas p-0.5">
          {onDockToSidebar && (
            <button
              type="button"
              onClick={onDockToSidebar}
              className="h-7 w-7 rounded-md text-tertiary hover:text-main hover:bg-state-hover flex items-center justify-center transition-colors"
              title={t('Move to sidebar')}
              aria-label={t('Move to sidebar')}
            >
              <PanelRightOpen className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          )}
        </div>
      )}
      <div
        ref={ref}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onPointerDown={handleUserScrollIntent}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        className={clsx(
          'h-full overflow-auto scrollbar-thin selectable',
          hasHeaderOverlay ? 'pt-16' : 'pt-4',
        )}
        // Room at the end for the bars floating above the composer, so the last message stays whole.
        style={{ paddingBottom: `calc(1rem + ${String(room)}px)` }}
      >
        <ChatColumn sidebar={sidebar}>
          <ConversationMessageList
            tab={tab}
            teamId={teamId}
            currentUrl={currentUrl}
            lastMsg={lastMsg}
            now={now}
            statusLabel={displayStatusLabel}
            sendingFeedback={sendingFeedback}
            hasEarlier={hasEarlier}
            captureEarlierAnchor={captureEarlierAnchor}
            onLoadEarlier={onLoadEarlier}
            activePlanCanAct={activePlanCanAct}
            onOpenNuphosLink={onOpenNuphosLink}
            onOpenAgentSettings={onOpenAgentSettings}
            onEditMessage={onEditMessage}
            isTeamAdmin={isTeamAdmin}
            onMessageFeedback={onMessageFeedback}
            onRequestFeedbackComment={setFeedbackCommentFor}
            allMessages={allMessages}
            voiceTranscriptHeld={voiceTranscriptHeld}
          />
        </ChatColumn>
      </div>
      <TurnRail messages={tab.messages} scrollRef={ref} onBeforeJump={lockScrollToHistory} />
      {jump.show && (
        <JumpToLatestButton unseen={jump.unseen} onClick={scrollToBottom} overlayHeight={room} />
      )}
      {feedbackCommentFor && (
        <FeedbackCommentDialog
          onClose={() => setFeedbackCommentFor(null)}
          onSubmit={(comment) => {
            onMessageFeedback?.(tab.sessionId, feedbackCommentFor, 'down', comment)
            setFeedbackCommentFor(null)
          }}
        />
      )}
    </div>
  )
}

type RetainedProps = Omit<ConversationProps, 'tab' | 'onLoadEarlier'> & {
  /** Every chat the panel keeps open. */
  tabs: Tab[]
  shown: Tab | null
  onLoadEarlier: (tabId: string) => void
}

/**
 * Each chat the panel keeps open stays mounted, hidden while another is shown,
 * so switching back to it shows it again instead of building it anew.
 */
export function RetainedConversations({
  tabs,
  shown,
  visible,
  composer,
  onLoadEarlier,
  ...props
}: RetainedProps) {
  return tabs.map((tab) => (
    <Activity key={tab.id} mode={tab === shown ? 'visible' : 'hidden'}>
      <RetainedConversation
        {...props}
        tab={tab}
        visible={visible && tab === shown}
        composer={tab === shown ? composer : null}
        onLoadEarlier={() => onLoadEarlier(tab.id)}
      />
    </Activity>
  ))
}

/** A kept chat as it shows: without the message being taken back or call-period text while live. */
function RetainedConversation({ tab, ...props }: ConversationProps) {
  const shown = useMemo(() => hidingRetracted(tab), [tab])
  const { callActive, visible, deferredCount } = useLiveVoiceTranscript(
    shown.sessionId,
    shown.messages,
    true,
    hasPendingApproval,
  )
  const displayTab = useMemo(
    () => (visible === shown.messages ? shown : { ...shown, messages: [...visible] }),
    [shown, visible],
  )

  return (
    <Conversation
      tab={displayTab}
      allMessages={shown.messages}
      callActive={callActive}
      voiceTranscriptHeld={deferredCount > 0}
      {...props}
    />
  )
}
