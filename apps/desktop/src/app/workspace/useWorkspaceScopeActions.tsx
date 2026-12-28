import { useCallback } from 'react'

import { isObservabilityActive } from '../../app/navItems'
import { cachedIsChannel } from '../../components/channels/channelKind'
import { seedChannelComposer } from '../../components/channels/channelSeed'
import { setSidebarMode } from '../../components/sidebar/sidebarModeStore'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { DEFAULT_KEY } from '../../lib/appRoutes'
import { copyLinkWithFeedback } from '../../lib/copyLink'
import { isTeamId } from '../../lib/teamId'

import { selectActiveTab, selectScope } from './store/workspaceState'

import type { WorkspaceAccountsResult } from './useWorkspaceAccounts'
import type { WorkspaceActiveTabResult } from './useWorkspaceActiveTab'
import type { WorkspaceInvitationsResult } from './useWorkspaceInvitations'
import type { WorkspaceNamespacesResult } from './useWorkspaceNamespaces'
import type { WorkspaceShellStateResult } from './useWorkspaceShellState'
import type { WorkspaceTabSyncResult } from './useWorkspaceTabSync'
import type { WorkspaceTeamResourcesResult } from './useWorkspaceTeamResources'
import type { WorkspaceTeamsResult } from './useWorkspaceTeams'
import type { WorkspaceProps } from './workspaceProps'
import type { AgentPromptSeed, WorkspaceTabState } from '../../app/workspaceTabState'
import type { AgentSessionSnapshot } from '../../components/agent/AgentPanel'
import type { Scope } from '../../types'

type Args = WorkspaceProps &
  WorkspaceShellStateResult &
  WorkspaceActiveTabResult &
  WorkspaceTabSyncResult &
  WorkspaceTeamsResult &
  WorkspaceInvitationsResult &
  WorkspaceTeamResourcesResult &
  WorkspaceNamespacesResult &
  WorkspaceAccountsResult

/**
 * A tab entering `next` on `defaultActive`, or on the scope's default page. A
 * team lands on the agent home: Connectors is a dialog, not a page to land on.
 */
export function enterScopeTabUpdate(
  tab: WorkspaceTabState,
  next: Scope,
  defaultActive?: string,
): WorkspaceTabState {
  const nextActive = defaultActive ?? (next.kind === 'team' ? 'team.agent' : DEFAULT_KEY[next.kind])
  const keepsObservability =
    nextActive === 'observability.dashboards' && isObservabilityActive(tab.active)

  return {
    ...tab,
    scope: next,
    active: nextActive,
    // Entering the agent page (e.g. the "Home" breadcrumb) always means
    // Agent Home, never a silently-reopened conversation — same rule as the
    // left "Agent" nav item.
    agentSessionId: nextActive === 'team.agent' ? null : tab.agentSessionId,
    target: null,
    grafanaInstance: keepsObservability ? tab.grafanaInstance : null,
    dashboardTarget: keepsObservability ? tab.dashboardTarget : null,
    traceDatasourceTarget: keepsObservability ? tab.traceDatasourceTarget : null,
    logDatasourceTarget: keepsObservability ? tab.logDatasourceTarget : null,
    // Scope changes land on a section root — drop any open connector
    // drill-down, and any open dashboard so Dashboards shows its list page.
    connectorDetail: null,
    nuphosDashboard: null,
    filter: '',
    refreshKey: tab.refreshKey + 1,
    count: 0,
    viewLoading: false,
    sshTerminal: null,
  }
}

export function useWorkspaceScopeActions(a: Args) {
  const {
    workspaceStore,
    workspaceActions,
    setAgentSidebarPendingImport,
    setWorkspaceDockExpanded,
    chatPromptNonceRef,
    setPendingChatPromptQueue,
    updateTab,
  } = a

  const enterScopeInTab = useCallback(
    (tabId: string, next: Scope, defaultActive?: string) => {
      updateTab(tabId, (tab) => enterScopeTabUpdate(tab, next, defaultActive))
    },
    [updateTab],
  )

  const enterScope = useCallback(
    (next: Scope, defaultActive?: string) => {
      const tab = selectActiveTab(workspaceStore.getState())

      if (tab) enterScopeInTab(tab.id, next, defaultActive)
    },
    [enterScopeInTab, workspaceStore],
  )

  const dockAgentToSidebar = useCallback(
    (snapshot: AgentSessionSnapshot | null) => {
      const tab = selectActiveTab(workspaceStore.getState())

      if (!tab) return
      setAgentSidebarPendingImport(snapshot)
      workspaceActions.selectSession(snapshot?.sessionId ?? null)
      updateTab(tab.id, (cur) =>
        cur.active === 'team.agent'
          ? {
              ...cur,
              active: 'team.new-tab',
              filter: '',
              count: 0,
              agentSessionId: null,
            }
          : cur,
      )
      workspaceActions.setDockOpen(true)
    },
    [setAgentSidebarPendingImport, updateTab, workspaceActions, workspaceStore],
  )

  const openConversationInNewTab = useCallback(
    (sessionId: string, ownerTeamId?: string) => {
      if (!sessionId) return
      const teamId = isTeamId(ownerTeamId)
        ? ownerTeamId
        : selectScope(workspaceStore.getState())?.teamId

      if (!teamId) return
      workspaceActions.selectSession(sessionId, { teamId })
    },
    [workspaceActions, workspaceStore],
  )

  const copyLink = useCallback(
    (href: string) =>
      copyLinkWithFeedback(href, (value) => navigator.clipboard.writeText(value), {
        onSuccess: () =>
          toast.success(t('Link copied'), undefined, {
            timeoutMs: 1200,
            dedupe: false,
          }),
        onError: () => toast.error(t('Could not copy link'), t('Clipboard was blocked.')),
      }).then(() => {}),
    [],
  )

  const enqueueChatPrompt = useCallback(
    (prompt: AgentPromptSeed) => {
      setPendingChatPromptQueue((prev) => [...prev, prompt])
    },
    [setPendingChatPromptQueue],
  )

  const consumeChatPrompt = useCallback(() => {
    setPendingChatPromptQueue((prev) => prev.slice(1))
  }, [setPendingChatPromptQueue])

  const openInChat = useCallback(
    (
      href: string,
      options?: { forceOpen?: boolean; mode?: 'mention' | 'text'; filePaths?: string[] },
    ) => {
      if (!href) return
      const mode = options?.mode ?? 'mention'
      const { sessionId, botTaskSessionId, mainPageOpen } = workspaceStore.getState()
      const teamId = selectScope(workspaceStore.getState())?.teamId

      // A Bot or group chat has its own composer, which never reads the Task prompt queue.
      // With a Bot Task open over the chat, the composer on screen is the Task's.
      if (!botTaskSessionId && sessionId && teamId && cachedIsChannel(teamId, sessionId)) {
        if (mainPageOpen) workspaceActions.selectSession(sessionId, { teamId })
        seedChannelComposer(sessionId, href, {
          mode,
          filePaths: options?.filePaths,
          replace: false,
        })

        return
      }
      // Bump the ref-backed monotonic counter so each push gets a strictly
      // larger nonce than any previously consumed one — even after the
      // consumer dequeues the prompt.
      chatPromptNonceRef.current += 1
      // A seeded prompt is an interactive entry — leave any audit read-only
      // context or the composer would refuse the seed.
      workspaceActions.setSessionReadOnly(false)
      const prompt = {
        text: href,
        mode,
        filePaths: options?.filePaths,
        nonce: chatPromptNonceRef.current,
      }

      // A Bot Task takes no new-Task prompt, so this must not wait behind one.
      if (botTaskSessionId) setPendingChatPromptQueue((prev) => [prompt, ...prev])
      else enqueueChatPrompt(prompt)
    },
    [
      chatPromptNonceRef,
      enqueueChatPrompt,
      setPendingChatPromptQueue,
      workspaceActions,
      workspaceStore,
    ],
  )

  // Open a fresh agent chat with a plain-text prompt. Auto-sends by default
  // (flows that hand off to the agent, such as cloud connector setup);
  // pass `send: false` to only prefill the composer — used by shortcuts that
  // seed context but want the user to review/edit the intent before sending
  // (e.g. Monitoring's "Watch in a task").
  const openAgentChatWithPrompt = useCallback(
    (prompt: string, options?: { send?: boolean; background?: boolean }) => {
      chatPromptNonceRef.current += 1
      workspaceActions.setSessionReadOnly(false)
      if (!options?.background) {
        workspaceActions.selectSession(null)
        setWorkspaceDockExpanded(false)
        // A new task's composer is on the Tasks page: on the Bots page the prompt
        // would wait unseen behind the New Bot screen and never send.
        const teamId = selectScope(workspaceStore.getState())?.teamId

        if (teamId) setSidebarMode(teamId, 1)
      }
      enqueueChatPrompt({
        text: prompt,
        autoSend: options?.send !== false,
        newChat: true,
        mode: 'text',
        replace: options?.send === false,
        nonce: chatPromptNonceRef.current,
      })
    },
    [
      chatPromptNonceRef,
      enqueueChatPrompt,
      workspaceActions,
      workspaceStore,
      setWorkspaceDockExpanded,
    ],
  )

  return {
    enterScopeInTab,
    enterScope,
    dockAgentToSidebar,
    openConversationInNewTab,
    copyLink,
    enqueueChatPrompt,
    consumeChatPrompt,
    openInChat,
    openAgentChatWithPrompt,
  }
}

export type WorkspaceScopeActionsResult = ReturnType<typeof useWorkspaceScopeActions>
