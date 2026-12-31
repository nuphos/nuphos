// Must stay first: it sets userData before any other module reads it.
// eslint-disable-next-line import-x/order -- the order is the point
import { userDataDir } from './main/app-paths'
import path from 'node:path'

import { app, BrowserWindow, ipcMain, nativeTheme, net, session } from 'electron'

import {
  initMainAnalytics,
  captureMain,
  captureMainException,
  shutdownMainAnalytics,
} from './analytics'
import { apiUrl } from './api-endpoint'
import * as asanaInstall from './asana-install'
import { routeBackendSocketsThroughSystemProxy } from './backend-socket'
import * as cloudflareInstall from './cloudflare-install'
import { watchCrashes } from './crash-reporter'
import * as discordInstall from './discord-install'
import * as githubInstall from './github-install'
import * as gitlabInstall from './gitlab-install'
import * as jiraInstall from './jira-install'
import * as k8s from './k8s'
import * as linearInstall from './linear-install'
<<<<<<< ours
import { runtimeDesktops } from './runtime-desktop'
=======
>>>>>>> theirs
import { runtimeTerminals } from './runtime-terminal'
import { localTerminals } from './local-terminal'
import { registerAppProtocolHandler, registerAppScheme } from './main/app-protocol'
import { startChangelogPolling } from './main/changelog'
import { routeFetchThroughChromium } from './main/chromium-fetch'
import { accountsChannels } from './main/channels-accounts'
import { agentChannels } from './main/channels-agent'
import { agentChannelChannels } from './main/channels-agent-channels'
import { agentReadChannels } from './main/channels-agent-read'
import { appChannels } from './main/channels-app'
import { cloudInfraChannels } from './main/channels-cloud-infra'
import { cloudOpsChannels } from './main/channels-cloud-ops'
import { cloudflareChannels } from './main/channels-cloudflare'
import { cloudflareAppsChannels } from './main/channels-cloudflare-apps'
import { connectChannels } from './main/channels-connect'
import { boxChannels } from './main/channels-box'
import { deviceChannels } from './main/channels-device'
import { gitChannels } from './main/channels-git'
import { instructionsChannels } from './main/channels-instructions'
import { integrationsChannels } from './main/channels-integrations'
import { k8sChannels } from './main/channels-k8s'
import { localTerminalChannels } from './main/channels-local-terminal'
import { monidChannels } from './main/channels-monid'
import { monitoringChannels } from './main/channels-monitoring'
import { posthogChannels } from './main/channels-posthog'
import { teamChannels } from './main/channels-team'
import { vaultChannels } from './main/channels-vault'
import { webhooksChannels } from './main/channels-webhooks'
import { mcpServersChannels } from './main/channels-mcp-servers'
import {
  findDeepLinkInArgv,
  flushPendingDeepLinks,
  handleDeepLink,
  initDeepLinkWindowHooks,
} from './main/deep-links'
import { startDevBackendHealthProbe } from './main/dev-backend-health'
import { isDev } from './main/env'
import { prepareFirstLaunch } from './main/first-launch'
import './main/account-leave'
import { initLocalRuntime, stopLocalRuntime } from './main/local-runtime'
import { resumeLocalSetupSync } from './main/local-setup-watch'
import { initMainLocale, onMainLocaleChange } from './main/i18n-electron.ts'
import { installApplicationMenu } from './main/menu'
import { applyAppIcon, readAppIcon, setDockBadge } from './main/app-icon'
import { acquireInstanceLock } from './main/instance-lock'
import { teardownOnQuit } from './main/quit-teardown'
import { readPersistedThemeSource } from './main/theme'
import { disposePointAndAsk, initPointAndAsk } from './main/point-and-ask'
import { initAutoUpdaterEvents, startUpdatePolling, stopUpdatePolling } from './main/updater'
import { initBrowserSessions } from './main/browser-sessions'
import { offerMoveIfReadOnly } from './main/move-to-applications'
import { initWindowChannels } from './main/window-channels'
import { isAppQuitting, markAppQuitting } from './main/window-session'
import { syncTitleBarOverlay } from './main/window-titlebar'
import { focusedAppWindow, restoreWindows, showMainWindow } from './main/windows'
import * as podExec from './pod-exec'
import * as plaudInstall from './plaud-install'
import * as posthogInstall from './posthog-install'
import * as sentryInstall from './sentry-install'
import { resolveShellEnv } from './shell-env'
import * as slackInstall from './slack-install'
import * as terminal from './terminal'

export type { UpdaterState } from './main/updater'

initDeepLinkWindowHooks({ focusedAppWindow, showMainWindow })

// Electron implements elastic overscroll through a renderer-process switch.
// Set it before app readiness so shared renderer processes also receive it;
// a per-window scrollBounce preference can be missed when Chromium reuses a
// renderer that was launched for an earlier webContents.
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('scroll-bounce')
}

// stdout/stderr are pipes to whoever launched us (the dev launcher, a
// terminal). When that end closes first, the next console.log raises EPIPE
// asynchronously on the stream — with no listener that is an uncaught
// exception and a crash dialog over a window that is otherwise fine.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EPIPE') throw err
  })
}

registerAppScheme()

// Custom URL scheme used by the GitHub App setup redirect.
// Dev Electron identifies as com.github.electron, so do not steal the production
// nuphos:// handler unless a local deep-link test explicitly opts in.
if (!isDev) {
  app.setAsDefaultProtocolClient(githubInstall.GITHUB_PROTOCOL)
} else if (process.env.ATLAS_REGISTER_NUPHOS_PROTOCOL === '1' && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(githubInstall.GITHUB_PROTOCOL, process.execPath, [
    path.resolve(process.argv[1] ?? ''),
  ])
}

// Single-instance lock: required so deep-link relaunches on Windows / Linux are
// delivered to the running window via `second-instance` instead of starting a
// duplicate process.
const claimIntro = prepareFirstLaunch(userDataDir)
const instanceLock = acquireInstanceLock(app)

// Only with the lock: it ends the Crashpad handlers a quit Nuphos left behind (#4708).
void instanceLock.then((got) => (got ? watchCrashes() : app.quit()))

let firstLaunchPending = instanceLock.then((got) => got && (isDev || claimIntro()))

ipcMain.handle('app:claimFirstLaunchIntro', () => {
  const showIntro = firstLaunchPending

  firstLaunchPending = Promise.resolve(false)

  return showIntro
})

app.on('second-instance', (_event, argv) => {
  // An update's relaunched copy asks for the lock while this one quits: no window for it.
  if (isAppQuitting()) return
  showMainWindow()
  const url = findDeepLinkInArgv(argv)

  if (url) handleDeepLink(url)
})

app.on('open-url', (event, url) => {
  event.preventDefault()
  handleDeepLink(url)
})

initWindowChannels()

app.on('before-quit', () => {
  markAppQuitting()
})

// Nothing stops before will-quit: a window can still cancel the quit after before-quit,
// and the app then lives on without its runtime, its computer offline.
teardownOnQuit(app, () => {
  captureMain('app_quit')
  githubInstall.cancelAllPending()
  gitlabInstall.cancelAllPending()
  cloudflareInstall.cancelAllPending()
  linearInstall.cancelAllPending()
  jiraInstall.cancelAllPending()
  asanaInstall.cancelAllPending()
  sentryInstall.cancelAllPending()
  posthogInstall.cancelAllPending()
  plaudInstall.cancelAllPending()
  slackInstall.cancelAllPending()
  discordInstall.cancelAllPending()
  k8s.stopAllPortForwards()
  disposePointAndAsk()
  terminal.closeAllSshSessions()
  localTerminals.closeAll()
  runtimeTerminals.closeAll()
  runtimeDesktops.closeAll()
  // Closes exec sessions and triggers deletion of any node-shell pods.
  podExec.closeAllPodExecSessions()
  stopUpdatePolling()
  // Fire-and-forget flush; the single in-flight batch (flushAt: 1) drains before exit.
  void shutdownMainAnalytics()

<<<<<<< ours
  // Hold the exit briefly so in-flight node-shell pod deletions can land —
=======
app.on('before-quit', (e) => {
  if (!quitTeardownRan) {
    quitTeardownRan = true
    if (!quitCaptured) {
      quitCaptured = true
      captureMain('app_quit')
    }
    githubInstall.cancelAllPending()
    gitlabInstall.cancelAllPending()
    cloudflareInstall.cancelAllPending()
    linearInstall.cancelAllPending()
    jiraInstall.cancelAllPending()
    asanaInstall.cancelAllPending()
    sentryInstall.cancelAllPending()
    posthogInstall.cancelAllPending()
    slackInstall.cancelAllPending()
    discordInstall.cancelAllPending()
    k8s.stopAllPortForwards()
    terminal.closeAllSshSessions()
    localTerminals.closeAll()
    runtimeTerminals.closeAll()
    // Closes exec sessions and triggers deletion of any node-shell pods.
    podExec.closeAllPodExecSessions()
    stopUpdatePolling()
    // Fire-and-forget flush; the event loop stays alive long enough for the
    // single in-flight batch (flushAt: 1) to drain before exit.
    void shutdownMainAnalytics()
  }
  // Hold the quit briefly so in-flight node-shell pod deletions can land —
>>>>>>> theirs
  // otherwise the app can exit before the API server removes a privileged pod.
  // Bounded by a timeout so quit never hangs.
  return Promise.allSettled([podExec.awaitNodeShellCleanup(2000), stopLocalRuntime()])
})

app
  .whenReady()
  .then(async () => {
    if (!(await instanceLock)) return
    routeFetchThroughChromium(net)
    // Before any window exists: web-contents-created only fires for contents created
    // after registration, or the first window never gets the will-attach-webview hook.
    initBrowserSessions()
    // Warm the shell env cache so the first local exec skips the shell probe.
    void resolveShellEnv()
    initMainAnalytics(app.getVersion())
    startDevBackendHealthProbe()
    // The tunnel's first dial must already know the proxy.
    void routeBackendSocketsThroughSystemProxy(session.defaultSession, apiUrl()).finally(
      initLocalRuntime,
    )
    captureMain('app_launched', {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      is_dev: isDev,
    })
    nativeTheme.themeSource = readPersistedThemeSource()
    applyAppIcon(readAppIcon())
    // When the OS appearance changes while themeSource follows it ('system'), the
    // renderer's own `matchMedia('prefers-color-scheme')` change event is
    // unreliable in Electron, so forward the native signal to every window. The
    // renderer decides whether to act on it (only when the preference is System).
    nativeTheme.on('updated', () => {
      for (const win of BrowserWindow.getAllWindows()) {
        syncTitleBarOverlay(win, nativeTheme.shouldUseDarkColors)
        win.webContents.send('app:nativeThemeUpdated', {
          shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
        })
      }
    })
    installApplicationMenu()
    onMainLocaleChange(installApplicationMenu)
    const localeLoaded = initMainLocale()

    setDockBadge(0)
    registerAppProtocolHandler()

    restoreWindows()
    flushPendingDeepLinks()
    initPointAndAsk()
    app.on('activate', () => {
      showMainWindow()
    })

    initAutoUpdaterEvents()
    startUpdatePolling()
    // Asked in the language picked in the app, once its text has loaded.
    void offerMoveIfReadOnly(localeLoaded)
    startChangelogPolling()
    resumeLocalSetupSync()
  })
  .catch((e: unknown) => {
    const err = e instanceof Error ? e : new Error(String(e))

    captureMainException(err, { kind: 'app_bootstrap_failed' })
    console.error('[bootstrap]', err)
  })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

const channels = {
  ...k8sChannels,
  ...appChannels,
  ...localTerminalChannels,
  ...teamChannels,
  ...accountsChannels,
  ...cloudflareChannels,
  ...cloudflareAppsChannels,
  ...monitoringChannels,
  ...integrationsChannels,
  ...monidChannels,
  ...posthogChannels,
  ...connectChannels,
  ...cloudInfraChannels,
  ...cloudOpsChannels,
  ...gitChannels,
  ...agentChannels,
  ...agentReadChannels,
  ...agentChannelChannels,
  ...instructionsChannels,
  ...webhooksChannels,
  ...mcpServersChannels,
  ...deviceChannels,
  ...boxChannels,
  ...vaultChannels,
} as const

for (const [name, handler] of Object.entries(channels)) {
  ipcMain.handle(name, handler as never)
}
