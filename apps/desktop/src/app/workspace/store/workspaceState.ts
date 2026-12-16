import { canStepNavigation } from '../../../lib/navHistory.ts'
import { isTeamManagementKey } from '../../../lib/teamOverviewNav.ts'
import { NO_SESSION_TAB_BUCKET_KEY } from '../../workspaceTabState.ts'

import type { ConnectorsDialogState } from './connectorsDialog'
import type { NavigationSnapshot } from '../../../lib/appRoutes'
import type { Scope } from '../../../types'
import type { WorkspaceTabState } from '../../workspaceTabState'

export type TeamScope = Extract<Scope, { kind: 'team' }>

/** One chat session's dock: its tab strip, focused tab, keep-alive set and
 *  open/closed state. `dockOpen` is runtime-only and never persisted. */
export type TabBucket = {
  tabs: WorkspaceTabState[]
  activeTabId: string | null
  mountedTabIds: ReadonlySet<string>
  dockOpen: boolean
}

export type WorkspaceState = {
  /** The chat session shown in the main pane; its bucket is the visible dock. */
  sessionId: string | null
  /** A Bot's Task opened over its chat (BotTaskMode), tracked in surfaceHistory. */
  botTaskSessionId: string | null
  /** A management page takes the chat's place; its tab lives in the main-page bucket. */
  mainPageOpen: boolean
  /** Runtime-only signal for repeated explicit New chat navigation. */
  newChatRequest: number
  sessionReadOnly: boolean
  /** Team identity for a session whose dock has no active tab to name one. */
  teamScope: TeamScope | null
  /** False until the account's teams arrive; restored tabs may name a team it has left. */
  teamsKnown: boolean
  buckets: Readonly<Record<string, TabBucket>>
  /** Session keys, least- to most-recently touched, for the resident cap. */
  recentSessionKeys: readonly string[]
  /** Back/forward across what the main pane showed: chats and the main page.
   *  Runtime-only; a dock tab keeps its own history for moves inside it. */
  surfaceHistory: readonly SurfaceEntry[]
  surfaceHistoryIndex: number
  /** The Connectors dialog, null while closed. Runtime-only. */
  connectorsDialog: ConnectorsDialogState | null
}

/** What the main pane shows. */
export type WorkspaceSurface = Pick<
  WorkspaceState,
  'sessionId' | 'botTaskSessionId' | 'sessionReadOnly' | 'teamScope' | 'mainPageOpen'
>

/** One entry of `surfaceHistory`: the surface, the main page's page when it is
 *  the main page, and when the user arrived there. */
export type SurfaceEntry = WorkspaceSurface & { page?: NavigationSnapshot; at: number }

export const EMPTY_BUCKET: TabBucket = {
  tabs: [],
  activeTabId: null,
  mountedTabIds: new Set(),
  dockOpen: false,
}

export const MAIN_PAGE_BUCKET_KEY = '__main-page__'
/** The dock beside the main page, as a chat has its own. */
export const MAIN_PAGE_DOCK_KEY = '__main-page-dock__'

/** Management pages only ever live in the main pane, never in a dock tab. */
export function isManagementTab(tab: WorkspaceTabState): boolean {
  return tab.scope.kind === 'team' && isTeamManagementKey(tab.active)
}

export function sessionKeyOf(sessionId: string | null): string {
  return sessionId ?? NO_SESSION_TAB_BUCKET_KEY
}

/** The dock beside whatever the main pane shows: the management page's, or the chat's. */
export function currentSessionKey(state: WorkspaceState): string {
  return state.mainPageOpen ? MAIN_PAGE_DOCK_KEY : sessionKeyOf(state.sessionId)
}

export function selectBucket(state: WorkspaceState, sessionKey: string): TabBucket {
  return state.buckets[sessionKey] ?? EMPTY_BUCKET
}

export function selectCurrentBucket(state: WorkspaceState): TabBucket {
  return selectBucket(state, currentSessionKey(state))
}

export function selectActiveTab(state: WorkspaceState): WorkspaceTabState | null {
  const bucket = selectCurrentBucket(state)

  return bucket.tabs.find((tab) => tab.id === bucket.activeTabId) ?? null
}

/** The management page the main pane shows in the chat's place. */
export function selectMainPageTab(state: WorkspaceState): WorkspaceTabState | null {
  if (!state.mainPageOpen) return null
  const bucket = selectBucket(state, MAIN_PAGE_BUCKET_KEY)

  return bucket.tabs.find((tab) => tab.id === bucket.activeTabId) ?? null
}

/** The active dock tab's scope wins (it can be narrower than a team); an empty
 *  dock falls back to the workspace's team rather than to no scope at all. No
 *  scope until the teams are known, so nothing loads for a team the account left. */
export function selectScope(state: WorkspaceState): Scope | null {
  if (!state.teamsKnown) return null

  return selectActiveTab(state)?.scope ?? selectMainPageTab(state)?.scope ?? state.teamScope
}

export function selectTabLocation(
  state: WorkspaceState,
  tabId: string,
): { sessionKey: string; tab: WorkspaceTabState } | null {
  const preferred = currentSessionKey(state)
  const keys = [preferred, ...Object.keys(state.buckets).filter((key) => key !== preferred)]

  for (const sessionKey of keys) {
    const tab = selectBucket(state, sessionKey).tabs.find((item) => item.id === tabId)

    if (tab) return { sessionKey, tab }
  }

  return null
}

export function selectAllResidentTabs(state: WorkspaceState): WorkspaceTabState[] {
  return Object.values(state.buckets).flatMap((bucket) => bucket.tabs)
}

/**
 * Browser tabs from every resident session, not just the visible one, and only
 * those whose page has actually been opened.
 *
 * A browser tab's state *is* its `<webview>` element: Electron destroys the
 * guest the moment that element leaves the DOM, and even reparenting it within
 * the document reloads the page. So the one way a browser tab can survive the
 * dock swapping chat session is for its pane never to unmount — which means the
 * main pane has to render it whether or not its session is the current one.
 * Restricting this to tabs their own bucket already mounted keeps a restored
 * tab from loading a page nobody has looked at yet.
 */
export function selectMountedBrowserTabs(
  buckets: Readonly<Record<string, TabBucket>>,
): WorkspaceTabState[] {
  return Object.values(buckets).flatMap((bucket) =>
    bucket.tabs.filter(
      (tab) =>
        (tab.active === 'team.browser' || tab.active === 'team.desktop') &&
        (tab.id === bucket.activeTabId || bucket.mountedTabIds.has(tab.id)),
    ),
  )
}

export function teamScopeOf(teamId: string): TeamScope {
  return { kind: 'team', teamId }
}

export function surfaceOf(state: WorkspaceSurface): WorkspaceSurface {
  const { sessionId, botTaskSessionId, sessionReadOnly, teamScope, mainPageOpen } = state

  return { sessionId, botTaskSessionId, sessionReadOnly, teamScope, mainPageOpen }
}

export function createWorkspaceState(
  buckets: Readonly<Record<string, TabBucket>> = {},
): WorkspaceState {
  const surface: WorkspaceSurface = {
    sessionId: null,
    botTaskSessionId: null,
    mainPageOpen: false,
    sessionReadOnly: false,
    teamScope: null,
  }

  return {
    ...surface,
    newChatRequest: 0,
    teamsKnown: false,
    buckets,
    recentSessionKeys: Object.keys(buckets),
    surfaceHistory: [{ ...surface, at: Date.now() }],
    surfaceHistoryIndex: 0,
    connectorsDialog: null,
  }
}

/**
 * What Back/Forward moves: an open dock's tab while it has somewhere to go,
 * and otherwise the one timeline of chats and main-page pages the pane showed.
 * The main page's own tab is never stepped: its stack can hold pages from an
 * earlier visit, which sent Back from a chat → Agents move to Inbox.
 */
export function selectHistoryStep(
  state: WorkspaceState,
  direction: -1 | 1,
): 'tab' | 'surface' | null {
  const tab = selectActiveTab(state)

  if (selectCurrentBucket(state).dockOpen && tab && canStepNavigation(tab, direction)) return 'tab'
  const index = state.surfaceHistoryIndex + direction

  return index >= 0 && index < state.surfaceHistory.length ? 'surface' : null
}

/** The sidebar follows the page it navigates: the dock's page while an expanded
 *  dock gives the sidebar that page's navigation, and otherwise the main page. */
export function sidebarSurface(
  mainPageActive: string | null,
  dockExpanded: boolean,
  pageActive: string,
) {
  return {
    dynamicNavigation: dockExpanded,
    active: dockExpanded ? pageActive : (mainPageActive ?? ''),
    chatShown: mainPageActive === null,
  }
}
