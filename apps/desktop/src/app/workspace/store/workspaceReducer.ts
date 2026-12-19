import { divertConnectorsPage } from './connectorsDialog.ts'
import { finalizeWorkspaceState } from './workspaceNormalize.ts'
import {
  MAIN_PAGE_BUCKET_KEY,
  MAIN_PAGE_DOCK_KEY,
  selectBucket,
  selectTabLocation,
  teamScopeOf,
} from './workspaceState.ts'
import {
  forgetSession,
  goToSurface,
  recordSurface,
  retainSurfaces,
  setBotTaskSurface,
  stepSurface,
} from './workspaceSurfaceHistory.ts'
import {
  activateTabIn,
  mountTabIn,
  adoptBucketsIn,
  closeOtherTabsIn,
  closeTabIn,
  mapTabsIn,
  openTabIn,
  reorderTabIn,
  retainTeamsIn,
  selectAdjacentIn,
  selectTabAtIn,
  updateTabIn,
} from './workspaceTabOps.ts'

import type { TabUpdater, WorkspaceAction, WorkspaceStoreDeps } from './workspaceActions'
import type { TabBucket, WorkspaceState } from './workspaceState'

function writeBucket(
  state: WorkspaceState,
  sessionKey: string,
  update: (bucket: TabBucket) => TabBucket,
): WorkspaceState {
  const bucket = selectBucket(state, sessionKey)
  const next = update(bucket)

  if (next === bucket) return state

  return { ...state, buckets: { ...state.buckets, [sessionKey]: next } }
}

function writeTabOwner(
  state: WorkspaceState,
  tabId: string,
  update: (bucket: TabBucket) => TabBucket,
) {
  const location = selectTabLocation(state, tabId)

  return location ? writeBucket(state, location.sessionKey, update) : state
}

function writeEveryBucket(state: WorkspaceState, update: (bucket: TabBucket) => TabBucket) {
  return Object.keys(state.buckets).reduce((acc, key) => writeBucket(acc, key, update), state)
}

function selectSession(
  state: WorkspaceState,
  action: Extract<WorkspaceAction, { type: 'selectSession' }>,
): WorkspaceState {
  const teamScope =
    action.teamId && action.teamId !== state.teamScope?.teamId
      ? teamScopeOf(action.teamId)
      : state.teamScope

  const mainPageOpen = action.keepMainPage === true && state.mainPageOpen

  const newChatRequest = action.resetHomeScroll ? state.newChatRequest + 1 : state.newChatRequest

  if (
    newChatRequest === state.newChatRequest &&
    action.sessionId === state.sessionId &&
    state.botTaskSessionId === null &&
    action.readOnly === state.sessionReadOnly &&
    teamScope === state.teamScope &&
    mainPageOpen === state.mainPageOpen
  ) {
    return state
  }

  return {
    ...state,
    sessionId: action.sessionId,
    botTaskSessionId: null,
    newChatRequest,
    sessionReadOnly: action.readOnly,
    teamScope,
    mainPageOpen,
  }
}

/** The main page keeps its tab (and history) while it stays on the team being opened. */
function openMainPage(
  state: WorkspaceState,
  teamId: string,
  deps: WorkspaceStoreDeps,
  updater?: TabUpdater,
): WorkspaceState {
  const next = writeBucket(state, MAIN_PAGE_BUCKET_KEY, (bucket) => {
    const active = bucket.tabs.find((tab) => tab.id === bucket.activeTabId)
    const opened =
      active?.scope.teamId === teamId
        ? bucket
        : (() => {
            const tab = deps.createTab(teamId)

            return { ...bucket, tabs: [tab], activeTabId: tab.id }
          })()

    return updater && opened.activeTabId ? updateTabIn(opened, opened.activeTabId, updater) : opened
  })

  return next.mainPageOpen && next.botTaskSessionId === null
    ? next
    : { ...next, mainPageOpen: true, botTaskSessionId: null }
}

function retainTeams(
  state: WorkspaceState,
  teamIds: readonly string[],
  preferredTeamId: string | null,
): WorkspaceState {
  const known = new Set(teamIds)
  const retained = writeEveryBucket(state, (bucket) =>
    retainTeamsIn(bucket, (teamId) => known.has(teamId)),
  )
  const next = retainSurfaces(
    retained.teamsKnown ? retained : { ...retained, teamsKnown: true },
    (surface) => !surface.teamScope || known.has(surface.teamScope.teamId),
  )

  if (next.teamScope && known.has(next.teamScope.teamId)) return next

  return { ...next, teamScope: preferredTeamId ? teamScopeOf(preferredTeamId) : null }
}

function removeTeam(state: WorkspaceState, teamId: string): WorkspaceState {
  const next = retainSurfaces(
    writeEveryBucket(state, (bucket) => retainTeamsIn(bucket, (id) => id !== teamId)),
    (surface) => surface.teamScope?.teamId !== teamId,
  )

  return next.teamScope?.teamId === teamId ? { ...next, teamScope: null } : next
}

const WORKSPACE_LEVEL_ACTIONS = [
  'selectSession',
  'openMainPage',
  'setBotTask',
  'stepSurface',
  'goToSurface',
  'forgetSession',
  'setSessionReadOnly',
  'switchTeam',
  'retainTeams',
  'removeTeam',
  'adoptBuckets',
  'releaseBuckets',
  'setConnectorsDialog',
] as const satisfies readonly WorkspaceAction['type'][]

type WorkspaceLevelAction = Extract<
  WorkspaceAction,
  { type: (typeof WORKSPACE_LEVEL_ACTIONS)[number] }
>
type TabAction = Exclude<WorkspaceAction, WorkspaceLevelAction>

function isTabAction(action: WorkspaceAction): action is TabAction {
  return !(WORKSPACE_LEVEL_ACTIONS as readonly string[]).includes(action.type)
}

function applyTabAction(state: WorkspaceState, action: TabAction): WorkspaceState {
  switch (action.type) {
    case 'setDockOpen':
      return writeBucket(state, action.sessionKey, (bucket) =>
        bucket.dockOpen === action.open && !(action.open && bucket.tabs.length === 0)
          ? bucket
          : { ...bucket, dockOpen: action.open },
      )
    case 'setTabs':
      return writeBucket(state, action.sessionKey, (bucket) =>
        bucket.tabs === action.tabs ? bucket : { ...bucket, tabs: action.tabs },
      )
    case 'openTab':
      return writeBucket(state, action.sessionKey, (bucket) =>
        openTabIn(bucket, action.tab, action.options),
      )
    case 'activateTab':
      return writeBucket(state, action.sessionKey, (bucket) => activateTabIn(bucket, action.tabId))
    case 'mountTab':
      return writeBucket(state, action.sessionKey, (bucket) => mountTabIn(bucket, action.tabId))
    case 'selectAdjacentTab':
      return writeBucket(state, action.sessionKey, (bucket) =>
        selectAdjacentIn(bucket, action.direction),
      )
    case 'selectTabAt':
      return writeBucket(state, action.sessionKey, (bucket) =>
        selectTabAtIn(bucket, action.position),
      )
    case 'mapTabs':
      return writeBucket(state, action.sessionKey, (bucket) => mapTabsIn(bucket, action.updater))
    case 'closeTab':
      return writeTabOwner(state, action.tabId, (bucket) => closeTabIn(bucket, action.tabId))
    case 'closeOtherTabs':
      return writeTabOwner(state, action.tabId, (bucket) => closeOtherTabsIn(bucket, action.tabId))
    case 'reorderTab':
      return writeTabOwner(state, action.tabId, (bucket) =>
        reorderTabIn(bucket, action.tabId, action.targetTabId, action.placement),
      )
    case 'updateTab':
      return writeTabOwner(state, action.tabId, (bucket) =>
        updateTabIn(bucket, action.tabId, action.updater, action.history),
      )
  }
}

function applyAction(
  state: WorkspaceState,
  action: WorkspaceAction,
  deps: WorkspaceStoreDeps,
): WorkspaceState {
  if (isTabAction(action)) return applyTabAction(state, action)
  switch (action.type) {
    case 'selectSession':
      return selectSession(state, action)
    case 'openMainPage':
      return openMainPage(state, action.teamId, deps, action.updater)
    case 'setBotTask':
      return setBotTaskSurface(state, action.sessionId)
    case 'forgetSession':
      return forgetSession(state, action.sessionId)
    case 'stepSurface':
      return stepSurface(state, action.direction)
    case 'goToSurface':
      return goToSurface(state, action.index)
    case 'setSessionReadOnly':
      return action.readOnly === state.sessionReadOnly
        ? state
        : { ...state, sessionReadOnly: action.readOnly }
    case 'switchTeam': {
      const tab = deps.createTab(action.teamId)
      const reset = writeBucket(state, action.sessionKey, (bucket) => ({
        ...bucket,
        tabs: [tab],
        activeTabId: tab.id,
      }))
      // The main page's dock outlives the switch; a tab left there from the old team would win the scope.
      const next = writeBucket(reset, MAIN_PAGE_DOCK_KEY, (bucket) =>
        retainTeamsIn(bucket, (id) => id === action.teamId),
      )

      return { ...next, teamScope: teamScopeOf(action.teamId) }
    }
    case 'retainTeams':
      return retainTeams(state, action.teamIds, action.preferredTeamId)
    case 'removeTeam':
      return removeTeam(state, action.teamId)
    case 'adoptBuckets': {
      const buckets = adoptBucketsIn(state.buckets, action.buckets)

      return buckets === state.buckets ? state : { ...state, buckets }
    }
    case 'releaseBuckets': {
      const kept = Object.entries(state.buckets).filter(([key]) => !action.keys.includes(key))

      return kept.length === Object.keys(state.buckets).length
        ? state
        : { ...state, buckets: Object.fromEntries(kept) }
    }
    case 'setConnectorsDialog':
      return action.dialog === state.connectorsDialog
        ? state
        : { ...state, connectorsDialog: action.dialog }
  }
}

export function workspaceReducer(
  state: WorkspaceState,
  action: WorkspaceAction,
  deps: WorkspaceStoreDeps,
): WorkspaceState {
  const next = divertConnectorsPage(state, applyAction(state, action, deps))

  if (next === state) return state

  const skipRecord =
    action.type === 'stepSurface' ||
    action.type === 'goToSurface' ||
    (action.type === 'setBotTask' && next.surfaceHistoryIndex !== state.surfaceHistoryIndex)
  const history = action.type === 'updateTab' ? action.history : undefined

  return finalizeWorkspaceState(state, skipRecord ? next : recordSurface(next, history), deps)
}
