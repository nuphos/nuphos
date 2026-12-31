<<<<<<< ours
import type {
  DesktopTarget,
  DockTerminalRequest,
  LocalTerminalEvent,
  RuntimeDesktopEvent,
  TerminalTarget,
} from './local-terminal-types'
=======
import type { LocalTerminalEvent, TerminalTarget } from './local-terminal-types'
>>>>>>> theirs
import type { Plan } from './plan-types.ts'
import type { K8sWatchEvent, K8sWatchKind, K8sWatchSubscribeResult } from './watch-types.ts'
import type { RegionShortcutAction } from '../lib/regionShortcut'
import type { SessionShortcutAction } from '../lib/sessionShortcuts'
import type { PodExecEvent, SshTerminalEvent } from '../types/aws-compute.ts'
import type { PodPort } from '../types/k8s-core.ts'
import type { PortForwardEvent, PortForwardInfo } from '../types/navigation.ts'

/** Actions electron/main/windows.ts sends on `app:shortcut`. */
export type AppShortcutAction =
  | 'search-sessions'
  | 'new-chat'
  | 'new-tab'
  | 'close-tab'
  | 'previous-tab'
  | 'next-tab'
  | 'open-settings'
  | 'open-team-settings'
  | 'open-computers'
  | 'open-updates'
  | 'toggle-sidebar'
  | 'toggle-dock'
  | 'toggle-dock-expanded'
  | 'shortcuts-help'
  | 'reopen-closed-tab'
  | `select-tab-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | `select-sidebar-tab-${1 | 2 | 3}`
  | SessionShortcutAction
  | RegionShortcutAction

/** One press of ⌘/Ctrl with = (or +), − or 0. */
export type PageZoomStep = 'in' | 'out' | 'reset'

/** What one pane shows, saved so a relaunch reopens it. */
export type PaneSurface = {
  sessionId: string | null
  readOnly: boolean
  teamId: string | null
  mainPageOpen: boolean
  dockOpen: boolean
}

/** The same tree as the workspace's split layout. */
export type PaneLayout = { id: string } | { direction: 'row' | 'column'; children: PaneLayout[] }

/** A window's split panes, the focused one, and what each shows. */
export type WindowSurface = {
  layout: PaneLayout
  activeId: string
  panes: Record<string, PaneSurface>
}

export type WindowShellApi = {
<<<<<<< ours
  onSidebarGesture?(callback: (phase: 'begin' | 'end') => void): () => void
  sidebarAlignmentFeedback?(): void
  takeWindowSurface?(): Promise<WindowSurface | null>
  reportWindowSurface?(surface: WindowSurface): void
  /** Opens a new window showing the page at `url`, with its dock expanded. */
  openPageWindow?(url: string): void
  /** The page this window was opened to show; null once taken or for any other window. */
  takeWindowPage?(): Promise<string | null>
  acceptDockTerminal(id: string): Promise<boolean>
  onDockTerminalRequest(callback: (request: DockTerminalRequest) => void): () => void
  localTerminalProcesses(): Promise<{ id: string; name: string }[]>
=======
  localTerminalDescribe(id: string): Promise<TerminalTarget | 'local' | null>
>>>>>>> theirs
  localTerminalStart(
    id: string,
    cols: number,
    rows: number,
    target?: TerminalTarget,
<<<<<<< ours
    conversationId?: string,
=======
>>>>>>> theirs
  ): Promise<{ id: string; shell: string }>
  localTerminalReplay(id: string): Promise<void>
  localTerminalInput(id: string, data: string): Promise<void>
  localTerminalResize(id: string, cols: number, rows: number): Promise<void>
  localTerminalClose(id: string): Promise<void>
  onLocalTerminalEvent(callback: (event: LocalTerminalEvent) => void): () => void
  runtimeDesktopStart(id: string, target: DesktopTarget): Promise<void>
  runtimeDesktopInput(id: string, data: string): Promise<void>
  runtimeDesktopClose(id: string): Promise<void>
  onRuntimeDesktopEvent(callback: (event: RuntimeDesktopEvent) => void): () => void
  appOpenExternal(url: string): Promise<void>
  appOpenSsh(url: string): Promise<void>
  sshTerminalInput(id: string, data: string): Promise<void>
  sshTerminalReplay(id: string): Promise<void>
  sshTerminalClose(id: string): Promise<void>
  onSshTerminalEvent(cb: (payload: SshTerminalEvent) => void): () => void
  podExecStart(
    id: string,
    context: string,
    namespace: string,
    pod: string,
    container: string,
    opts?: { cols?: number; rows?: number; shell?: string },
  ): Promise<{ id: string }>
  nodeExecStart(
    id: string,
    context: string,
    node: string,
    opts?: { cols?: number; rows?: number },
  ): Promise<{ id: string }>
  podExecHasSession(id: string): Promise<boolean>
  podExecDetach(id: string): Promise<void>
  podExecCloseTabScope(tabId: string, scope: string | null): Promise<void>
  podExecInput(id: string, data: string): Promise<void>
  podExecResize(id: string, cols: number, rows: number): Promise<void>
  podExecReplay(id: string): Promise<void>
  podExecClose(id: string): Promise<void>
  onPodExecEvent(cb: (payload: PodExecEvent) => void): () => void
  onAgentEvent(cb: (payload: { streamId: string; event: unknown }) => void): () => void
  /** A team's conversation that changed; `sessionId` null: the push stream came up or went down. */
  onAgentChanges(
    cb: (change: {
      teamId: string
      sessionId: string | null
      connected?: boolean
      groupPhotoChanged?: boolean
    }) => void,
  ): () => void
  onAgentPlanUpdated(cb: (payload: { plan: Plan }) => void): () => void
  onAppShortcut(cb: (action: AppShortcutAction) => void): () => void
  /** The window is closing, or hiding to the tray: whatever holds the microphone lets go. */
  onWindowClosing(cb: () => void): () => void
  suspendAppShortcuts(suspended: boolean): void
  /** A visible chat owns the session shortcuts, so the main process may swallow them. */
  setSessionShortcutsActive(active: boolean): void
  /**
   * Until the returned function runs, ⌘/Ctrl with = − 0 stop zooming the window: the main
   * process keeps them from the page and the menu, and sends each press to `onKey`.
   */
  claimPageZoomKeys(onKey: (step: PageZoomStep) => void): () => void
  k8sStartPortForward(
    context: string,
    ns: string,
    pod: string,
    targetPort: number,
    localPort?: number,
  ): Promise<PortForwardInfo>
  k8sStartServicePortForward(
    context: string,
    ns: string,
    service: string,
    servicePort: number,
    localPort?: number,
  ): Promise<PortForwardInfo>
  k8sGetPodPortForwardOptions(context: string, ns: string, pod: string): Promise<PodPort[]>
  k8sGetServicePortForwardOptions(context: string, ns: string, service: string): Promise<PodPort[]>
  k8sStopPortForward(id: string): Promise<void>
  k8sListPortForwards(): Promise<PortForwardInfo[]>
  onPortForwardEvent(cb: (payload: PortForwardEvent) => void): () => void
  k8sWatchSubscribe(
    context: string,
    kind: K8sWatchKind,
    namespace: string | null,
  ): Promise<K8sWatchSubscribeResult>
  k8sWatchUnsubscribe(subscriptionId: string): Promise<void>
  k8sWatchRefresh(context: string, kind: K8sWatchKind, namespace: string | null): Promise<void>
  onK8sWatchEvent(cb: (payload: K8sWatchEvent) => void): () => void
}
