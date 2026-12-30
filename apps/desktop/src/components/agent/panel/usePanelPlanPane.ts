import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { agentSessionsQuery } from '../../sidebar/agentSessions'
import { findLatestPlanReference } from '../planReference'
import { usePlan } from '../planUpdates'

import { locateChatTarget } from './chatTarget'
import { credentialSelectionSignature } from './credentialAccess'
import { runLoadEarlierMessages } from './loadEarlierMessages'
import { serverHasConversation, sessionActionGates } from './sessionActions'

import type { ActivePlan } from './applyEvent'
import type { JournalChatTarget } from '../JournalPanel'
import type { PanelCtx } from './ctx'
import type { Tab } from './model'

/** How far back a link to a message pages before giving up: 600 messages. */
const MAX_LOCATE_PAGES = 20

type Acc = Pick<
  PanelCtx,
  | 'activeId'
  | 'activeTab'
  | 'credentialAccessRef'
  | 'lastCredentialSyncedRef'
  | 'onImportConsumed'
  | 'onLocateConsumed'
  | 'onTitleChange'
  | 'openingConversation'
  | 'panelRootRef'
  | 'pendingImport'
  | 'pendingLocate'
  | 'refreshHistory'
  | 'sendableCredentialAccess'
  | 'sessionIdProp'
  | 'setActiveId'
  | 'setTabs'
  | 'tabsRef'
  | 'teamId'
  | 'variant'
  | 'visible'
>

export function usePanelPlanPane(acc: Acc) {
  const {
    activeId,
    activeTab,
    credentialAccessRef,
    lastCredentialSyncedRef,
    onImportConsumed,
    onLocateConsumed,
    onTitleChange,
    openingConversation,
    panelRootRef,
    pendingImport,
    pendingLocate,
    refreshHistory,
    sendableCredentialAccess,
    sessionIdProp,
    setActiveId,
    setTabs,
    tabsRef,
    teamId,
    variant,
    visible,
  } = acc

  // Find the latest Plan-producing tool call in the active tab. Both the
  // generic plan_create tool and typed resource proposal tools persist normal
  // Plan docs; their content + live status come straight from the same API.
  const resolvedPlanRef = useMemo(() => {
    if (!activeTab) return null

    return findLatestPlanReference(activeTab.messages)
  }, [activeTab])
  const { plan: activePlanDoc } = usePlan(resolvedPlanRef?.planId, teamId, {
    keepPolling: activeTab?.streaming ?? false,
  })

  const activePlan = useMemo<ActivePlan | null>(() => {
    if (!resolvedPlanRef || !activePlanDoc) return null
    if (activePlanDoc.id !== resolvedPlanRef.planId) return null

    return {
      toolCallId: resolvedPlanRef.toolCallId,
      planId: resolvedPlanRef.planId,
      plan: activePlanDoc,
    }
  }, [resolvedPlanRef, activePlanDoc])

  const canUseJournalPane = variant === 'page'
  // Audit journal remains a detail pane. Plans deliberately do not share this
  // surface anymore: their canonical presentation is the inline chat card.
  const [journalPaneOpen, setJournalPaneOpen] = useState(false)
  // Journal entry the pane should scroll to (chat -> journal anchoring).
  // Chat->journal anchoring lost its entry points when the audit-journal
  // buttons were removed; the pane still accepts a focus target, so keep the
  // (now always-null) value it renders with.
  const [journalFocus] = useState<JournalChatTarget | null>(null)
  // journal -> chat: scroll the transcript to the anchored message/tool card
  // and flash it. DOM query over React state on purpose — anchors are plain
  // data attributes and the transcript is virtual-scroll-free.
  const locateInChat = useCallback((target: JournalChatTarget): boolean => {
    const root = panelRootRef.current

    return root ? locateChatTarget(root, target) : false
  }, [])

  // Audit-log deep link: once the requested conversation is active and its
  // transcript has rendered the anchored element, scroll+flash it. Retries
  // briefly because the transcript loads asynchronously after the open.
  useEffect(() => {
    if (!pendingLocate) return
    if (activeTab?.sessionId !== pendingLocate.sessionId) return
    const { sessionId, target } = pendingLocate
    let attempts = 0
    // Where the transcript began when an earlier page was last asked for, and how many were.
    let askedFrom = 0
    let pages = 0
    const timer = window.setInterval(() => {
      const tab = tabsRef.current.find((open) => open.sessionId === sessionId)
      const from = tab?.historyBaseIndex ?? 0

      if (tab?.loadingEarlier) return
      attempts += 1
      if (locateInChat(target) || attempts >= 20) {
        window.clearInterval(timer)
        onLocateConsumed?.()
      } else if (
        // A message further back than the loaded tail: page up to it.
        tab &&
        from > 0 &&
        from !== askedFrom &&
        pages < MAX_LOCATE_PAGES &&
        !tab.messages.some((message) => message.id === target.messageId) &&
        target.messageId &&
        !target.toolCallId
      ) {
        askedFrom = from
        pages += 1
        attempts = 0
        void runLoadEarlierMessages({ setTabs, tabsRef, teamId }, tab.id)
      }
    }, 250)

    return () => window.clearInterval(timer)
  }, [
    pendingLocate,
    activeTab?.sessionId,
    locateInChat,
    onLocateConsumed,
    setTabs,
    tabsRef,
    teamId,
  ])
  // Reset the journal pane when switching conversations.
  const [journalPaneTabId, setJournalPaneTabId] = useState(activeId)

  if (activeId !== journalPaneTabId) {
    setJournalPaneTabId(activeId)
    setJournalPaneOpen(false)
  }

  // The latest plan's card keeps polling while its tab streams.
  const activePlanCanAct = useMemo(() => {
    if (!activePlan || !activeTab) return null

    return {
      toolCallId: activePlan.toolCallId,
      keepPolling: activeTab.streaming,
    }
  }, [activePlan, activeTab])
  const onTitleChangeRef = useRef(onTitleChange)
  const unavailable = openingConversation?.unavailable ? openingConversation.sessionId : null

  useEffect(() => {
    onTitleChangeRef.current = onTitleChange
  }, [onTitleChange])
  // Re-reported when the server comes to have the chat, not on every streamed delta.
  const stored = activeTab ? serverHasConversation(activeTab) : false
  // The name the sidebar lists the chat by, so a rename made anywhere reaches the titlebar too.
  // Read from what the sidebar already listed; it asks the backend nothing.
  const { data: listedTitle } = useQuery({
    ...agentSessionsQuery(teamId ?? ''),
    enabled: false,
    select: (rows) => rows.find((row) => row.sessionId === activeTab?.sessionId)?.title,
  })

  useEffect(() => {
    // Also fires on sessionIdProp change so the parent's pageHref closure is
    // fresh when setPageMeta gates updates by canonicalHref. That means it can
    // fire while the panel still holds the PREVIOUS conversation, so the title
    // is reported with the session it belongs to — a consumer that already
    // knows the title of the one it asked for can ignore the stale report
    // instead of flickering back through it.
    // A chat that cannot be read is reported as not saved and untitled, so the
    // titlebar offers nothing (share, rename, fork) that would only fail on it.
    const shown: (Partial<Tab> & Pick<Tab, 'sessionId'>) | null = unavailable
      ? { sessionId: unavailable, unsaved: true }
      : activeTab
    const gates = sessionActionGates(shown)

    onTitleChangeRef.current?.(
      (unavailable ? '' : listedTitle || shown?.title)?.trim() || '',
      shown?.sessionId ?? null,
      shown?.agentRuntime,
      gates.canRename,
      shown?.runtimeId,
      gates.canArchive,
      gates.saved,
      gates.watching,
    )
  }, [
    unavailable,
    activeTab?.readOnly,
    activeTab?.foreign,
    activeTab?.title,
    listedTitle,
    activeTab?.sessionId,
    activeTab?.agentRuntime,
    activeTab?.runtimeId,
    activeTab?.canManage,
    activeTab?.archived,
    activeTab?.watching,
    activeTab?.unsaved,
    stored,
    sessionIdProp,
  ])

  useEffect(() => {
    // Kicking off the fetch is the effect; the loading flag it raises is the
    // request's own state, not state derived from anything rendered here.

    if (visible) void refreshHistory()
  }, [visible, refreshHistory])

  useEffect(() => {
    if (!pendingImport) return
    const imported = {
      ...pendingImport,
      // A tab handed over from another surface carries whatever selection that
      // surface had, which may predate a connector deletion.
      credentialAccess: sendableCredentialAccess(pendingImport.credentialAccess),
      // An earlier-page fetch never survives the surface handoff; a stale true
      // would permanently block scroll-up paging on the imported tab.
      loadingEarlier: false,
    }

    credentialAccessRef.current.set(imported.sessionId, imported.credentialAccess)
    lastCredentialSyncedRef.current.set(
      imported.sessionId,
      credentialSelectionSignature(imported.credentialAccess),
    )
    // Consuming the handoff is an event, not derived state: the credential refs
    // above must land in the same synchronous step as the tab they describe.

    setTabs([imported])
    setActiveId(pendingImport.id)
    onImportConsumed?.()
  }, [pendingImport, onImportConsumed, sendableCredentialAccess])

  return {
    activePlan,
    canUseJournalPane,
    journalPaneOpen,
    setJournalPaneOpen,
    journalFocus,
    locateInChat,
    activePlanCanAct,
  }
}
