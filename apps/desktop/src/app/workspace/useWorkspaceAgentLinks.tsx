import { useCallback, useEffect, useRef } from 'react'

import { api } from '../../api'
import { writeAccountStorage } from '../../app/accountStorage'
import { LAST_TEAM_STORAGE_KEY } from '../../app/workspaceTabState'
import { openChatWithBot } from '../../components/channels/botChannel'
import { seedChannelComposer } from '../../components/channels/channelSeed'
import { setSidebarMode } from '../../components/sidebar/sidebarModeStore'
import { toast } from '../../components/ui/toast'
import { useStableCallback } from '../../hooks/useStableCallback'
import { t } from '../../i18n'
import { ATLAS_WEB_BASE_URL } from '../../lib/webBaseUrl'

import { exposeDockBrowserTabs } from './store/dockBrowserTabs'
import { selectScope } from './store/workspaceState'
import { useWorkspacePane } from './WorkspacePaneContext'

import type { WorkspaceAccountsResult } from './useWorkspaceAccounts'
import type { WorkspaceActiveTabResult } from './useWorkspaceActiveTab'
import type { WorkspaceInvitationsResult } from './useWorkspaceInvitations'
import type { WorkspaceNamespacesResult } from './useWorkspaceNamespaces'
import type { WorkspaceScopeActionsResult } from './useWorkspaceScopeActions'
import type { WorkspaceShellStateResult } from './useWorkspaceShellState'
import type { WorkspaceTabSyncResult } from './useWorkspaceTabSync'
import type { WorkspaceTeamResourcesResult } from './useWorkspaceTeamResources'
import type { WorkspaceTeamsResult } from './useWorkspaceTeams'
import type { WorkspaceProps } from './workspaceProps'
import type { AgentChatDeepLinkPayload, AgentFocusSessionPayload } from '../../api'
import type { JournalChatTarget } from '../../lib/journalEvent'

type Args = WorkspaceProps &
  WorkspaceShellStateResult &
  WorkspaceActiveTabResult &
  WorkspaceTabSyncResult &
  WorkspaceTeamsResult &
  WorkspaceInvitationsResult &
  WorkspaceTeamResourcesResult &
  WorkspaceNamespacesResult &
  WorkspaceAccountsResult &
  WorkspaceScopeActionsResult

export function useWorkspaceAgentLinks(a: Args) {
  const pane = useWorkspacePane()
  const paneActive = pane?.active ?? true
  const focusSession = pane?.focusSession
  const {
    user,
    workspaceActions,
    setError,
    setAgentSidebarPendingImport,
    setAgentSidebarPendingFork,
    setAuditChatLocate,
    chatPromptNonceRef,
    workspaceStore,
    openConversationInNewTab,
    enqueueChatPrompt,
    openInChat,
  } = a

  const openAgentChatDeepLink = useCallback(
    (payload: AgentChatDeepLinkPayload) => {
      if (payload.teamId) workspaceActions.enterTeam(payload.teamId)
      const text = [
        payload.prompt,
        payload.cwd ? `Working directory: ${payload.cwd}` : '',
        payload.source ? `Source: ${payload.source}` : '',
      ]
        .filter(Boolean)
        .join('\n\n')

      const teamId = payload.teamId ?? selectScope(workspaceStore.getState())?.teamId
      const open = (sessionId: string, tid: string) => {
        if (!focusSession?.(sessionId, tid)) openConversationInNewTab(sessionId, tid)
      }

      // Point and Ask's question for a Bot: sent in the chat the viewer has with it, on Bots.
      if (payload.send && payload.botId && teamId) {
        openChatWithBot(teamId, payload.botId).then(
          (chatId) => {
            seedChannelComposer(chatId, text, { filePaths: payload.files, autoSend: true })
            setSidebarMode(teamId, 0)
            open(chatId, teamId)
          },
          (error: unknown) => toast.apiError(t('Failed to open task'), error),
        )

        return
      }
      // Point and Ask's question was read and sent in its own window: into its task, or a new one.
      const into = payload.send && payload.sessionId

      if (into && teamId) open(into, teamId)
      // As for any new task with a prompt: its composer is on the Tasks page.
      if (teamId) setSidebarMode(teamId, 1)
      chatPromptNonceRef.current += 1
      workspaceActions.setSessionReadOnly(false)
      // Left in the composer for the user to read and send, unless it was sent already.
      enqueueChatPrompt({
        text,
        filePaths: payload.files,
        newChat: !into,
        autoSend: payload.send,
        mode: 'text',
        nonce: chatPromptNonceRef.current,
      })
    },
    [
      chatPromptNonceRef,
      enqueueChatPrompt,
      focusSession,
      openConversationInNewTab,
      workspaceActions,
      workspaceStore,
    ],
  )

  useEffect(() => {
    if (paneActive) return api.onAgentChatDeepLink(openAgentChatDeepLink)
  }, [paneActive, openAgentChatDeepLink])

  // Clicking the "agent finished" notification: the main process only raises
  // the window, so the surface still holding that conversation has to be
  // brought forward here.
  // The iPhone's Dock panel asks for one of its browser tabs the same way, naming the dock tab.
  const focusAgentSession = useCallback(
    ({ sessionId, teamId, dockTab }: AgentFocusSessionPayload) => {
      if (!focusSession?.(sessionId, teamId)) openConversationInNewTab(sessionId, teamId)
      if (!dockTab) return
      workspaceActions.activateTab(dockTab)
      workspaceActions.setDockOpen(true)
    },
    [focusSession, openConversationInNewTab, workspaceActions],
  )

  useEffect(
    () =>
      exposeDockBrowserTabs({
        userId: user.id,
        getState: workspaceStore.getState,
        dispatch: workspaceStore.dispatch,
        actions: workspaceStore.actions,
      }),
    [user.id, workspaceStore],
  )

  useEffect(() => {
    if (paneActive) return api.onAgentFocusSession(focusAgentSession)
  }, [paneActive, focusAgentSession])

  // "Open in chat" from the Plans library: stay on the current page, open the
  // docked agent sidebar, and seed the composer with a mention chip for the
  // plan (rendered as "Plan #N"), waiting for the user to send. Reuses the
  // same channel as the "Fix in chat" affordance.
  const planChatInFlightRef = useRef(false)
  const openPlanInChat = useCallback(
    (planId: string) => {
      const tid = selectScope(workspaceStore.getState())?.teamId

      // In-flight guard: rapid double-clicks must not enqueue overlapping
      // resume/fork operations.
      if (!planId || !tid || planChatInFlightRef.current) return
      planChatInFlightRef.current = true
      const seedPlanLink = () => openInChat(`${ATLAS_WEB_BASE_URL}/teams/${tid}/plans/${planId}`)

      // Continue a plan in the conversation it was proposed in:
      //  - your own plan  → resume that conversation in place (full context,
      //    writable; no duplicate fork);
      //  - someone else's → fork a writable copy carrying the context, since
      //    only the owner can write to the original.
      // Legacy plans with no source conversation fall back to seeding the
      // self-contained plan link.
      void api
        .agentGetPlan(planId, tid)
        .then((plan) => {
          if (!plan.sourceConversationId) {
            seedPlanLink()

            return
          }
          if (plan.createdBy === user.id) {
            workspaceActions.selectSession(plan.sourceConversationId)
          } else {
            // Clear the previously shown session first so sidebar reconciliation
            // can't race and clobber the forked tab.
            workspaceActions.selectSession(null)
            setAgentSidebarPendingFork(plan.sourceConversationId)
          }
        })
        .catch(seedPlanLink)
        .finally(() => {
          planChatInFlightRef.current = false
        })
    },
    [openInChat, setAgentSidebarPendingFork, user.id, workspaceActions, workspaceStore],
  )

  // Open a conversation surfaced by the Audit log: always a
  // read-only viewer, own session or not — an audit surface must never expose
  // approve/composer/fork. The backend already serves foreign team sessions
  // read-only; the flag additionally forces read-only for one's own.
  const openAuditConversation = useCallback(
    (sessionId: string, locate?: JournalChatTarget) => {
      if (!sessionId) return
      // A pending fork/import queued just before this click would land a
      // writable tab over the audit view — the audit open supersedes both.
      setAgentSidebarPendingFork(null)
      setAgentSidebarPendingImport(null)
      workspaceActions.selectSession(sessionId, { readOnly: true })
      setAuditChatLocate(locate ? { sessionId, target: locate } : null)
    },
    [
      setAgentSidebarPendingFork,
      setAgentSidebarPendingImport,
      setAuditChatLocate,
      workspaceActions,
    ],
  )

  const closeOtherPanes = useStableCallback(() => pane?.closeOtherPanes())
  const switchTeam = useCallback(
    (nextTeamId: string) => {
      closeOtherPanes()
      workspaceActions.switchTeam(nextTeamId)
      writeAccountStorage(LAST_TEAM_STORAGE_KEY, nextTeamId)
      setError(null)
    },
    [closeOtherPanes, setError, workspaceActions],
  )

  return {
    openPlanInChat,
    openAuditConversation,
    switchTeam,
  }
}

export type WorkspaceAgentLinksResult = ReturnType<typeof useWorkspaceAgentLinks>
