import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BrowserWindow, nativeTheme, session } from 'electron'

import { apiUrl } from '../api-endpoint'
import { raiseWindow } from '../window-raise'

import { flushPendingDeepLinks } from './deep-links'
import { APP_NAME, isDev } from './env'
import { guardFrames } from './frame-guards'
import { openExternal } from './open-external'
import { initSidebarGestures } from './sidebar-gestures'
import { sidebarShortcutAction } from './sidebar-shortcuts'
import { closeLastWindowToTray } from './tray'
import {
  isAppQuitting,
  lastClosedWindow,
  placementFor,
  readSavedWindows,
  trackWindow,
} from './window-session'
import { MIN_WINDOW_SIZE } from './window-session-core'
import { windowShortcut } from './window-shortcuts'
import { titleBarOverlayFor, trackTitleBarOverlay } from './window-titlebar'
import { trafficLightPositionFor, zoomForKey, zoomStepForKey } from './zoom'

import type { SavedWindow } from './window-session-core'
import type { AppShortcutAction as AppShortcut } from '../../src/api/window-shell'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const appWindows = new Set<BrowserWindow>()
const appWindowFocusOrder: BrowserWindow[] = []

function rememberAppWindowFocus(win: BrowserWindow) {
  const index = appWindowFocusOrder.indexOf(win)

  if (index !== -1) appWindowFocusOrder.splice(index, 1)
  appWindowFocusOrder.push(win)
}

function forgetAppWindow(win: BrowserWindow) {
  appWindows.delete(win)
  const index = appWindowFocusOrder.indexOf(win)

  if (index !== -1) appWindowFocusOrder.splice(index, 1)
}

function mostRecentlyFocusedAppWindow(except?: BrowserWindow): BrowserWindow | null {
  for (let index = appWindowFocusOrder.length - 1; index >= 0; index -= 1) {
    const win = appWindowFocusOrder[index]

    if (win === except || win.isDestroyed() || !appWindows.has(win)) continue

    return win
  }

  return [...appWindows].find((win) => win !== except && !win.isDestroyed()) ?? null
}

export function mostRecentlyFocusedVisibleAppWindow(except?: BrowserWindow): BrowserWindow | null {
  for (let index = appWindowFocusOrder.length - 1; index >= 0; index -= 1) {
    const win = appWindowFocusOrder[index]

    if (win === except || win.isDestroyed() || !appWindows.has(win) || !win.isVisible()) continue

    return win
  }

  return (
    [...appWindows].find((win) => win !== except && !win.isDestroyed() && win.isVisible()) ?? null
  )
}

export function focusedAppWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow()

  if (focused && appWindows.has(focused)) return focused

  return mostRecentlyFocusedAppWindow()
}

export function showMainWindow(): BrowserWindow {
  const existing = focusedAppWindow()

  if (existing) {
    raiseWindow(existing)

    return existing
  }

  // A freshly created window starts hidden (show: false) and reveals itself
  // via its own 'ready-to-show' handler. Calling raiseWindow() here would fire
  // win.show() before the first paint, causing the blank-window flash the
  // ready-to-show pattern exists to prevent.
  return createWindow()
}

export function dispatchAppShortcut(action: AppShortcut) {
  const win = showMainWindow()

  win.webContents.send('app:shortcut', action)
}

/** Reopens the windows the last run left open, or one default window. */
export function restoreWindows() {
  // Connect to the backend while the window loads, so its first request skips
  // the DNS lookup and TLS handshake.
  session.defaultSession.preconnect({ url: apiUrl(), numSockets: 1 })
  const saved = readSavedWindows()

  if (saved.length === 0) createWindow(null)
  for (const window of saved) createWindow(window)
}

/**
 * With no window open, a new one takes the last closed window's place. A `hidden` one stays
 * out of sight until the app is activated, holding an agent's browser tabs in its dock.
 */
export function createWindow(
  restore: SavedWindow | null = lastClosedWindow(),
  { hidden = false } = {},
): BrowserWindow {
  const isDarwin = process.platform === 'darwin'
  const isWindows = process.platform === 'win32'
  const placement = placementFor(restore)
  const win = new BrowserWindow({
    title: APP_NAME,
    ...placement.bounds,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    // macOS uses hidden chrome so native traffic lights can track page zoom.
    // Windows/Linux use a frameless titlebar; hiddenInset is ignored on Windows.
    titleBarStyle: 'hidden',
    ...(isDarwin ? { trafficLightPosition: trafficLightPositionFor(1) } : {}),
    // Windows and Linux: draw the native minimize/maximize/close caption buttons
    // as an overlay on the top-right of our custom titlebar. Transparent
    // background lets them sit over whatever chrome color the active theme
    // paints, and the height is the title strip's own, so they line up with the
    // sidebar header and stay clear of the sheets below. syncTitleBarOverlay
    // keeps both right as the theme and page zoom change.
    ...titleBarOverlayFor(process.platform, { dark: nativeTheme.shouldUseDarkColors }),
    // macOS paints the sidebar region with native vibrancy/blur; Windows 11 gets
    // the equivalent via the Mica backdrop material. Both need a transparent
    // window background so the material shows through where the renderer leaves
    // gaps (root + translucent `.sidebar-surface`). Linux has no backdrop API, so
    // it keeps the opaque background to avoid flashes during load.
    ...(isDarwin
      ? { vibrancy: 'sidebar' as const, visualEffectState: 'active' as const }
      : isWindows
        ? { backgroundColor: '#00000000', backgroundMaterial: 'mica' as const }
        : { backgroundColor: '#0f0e11' }),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Use the native macOS rubber-band effect when a scroll container reaches
      // either edge. Other platforms keep Chromium's default scroll behavior.
      scrollBounce: isDarwin,
      // Used by the What's New reader and Browser dock tabs; webview-guard
      // enforces isolated browser sessions and restricts the reader to the
      // changelog origin by initWebviewGuard().
      webviewTag: true,
    },
  })

  trackTitleBarOverlay(win, process.platform)
  initSidebarGestures()

  const publishFullScreen = () => {
    if (!win.isDestroyed()) win.webContents.send('app:fullScreenChanged', win.isFullScreen())
  }

  win.on('enter-full-screen', publishFullScreen)
  win.on('leave-full-screen', publishFullScreen)
  win.webContents.on('did-finish-load', publishFullScreen)

  appWindows.add(win)
  rememberAppWindowFocus(win)
  trackWindow(win, restore)

  win.once('ready-to-show', () => {
    if (hidden) return
    if (placement.maximized) win.maximize()
    win.show()
    if (placement.fullScreen) win.setFullScreen(true)
    // Readiness marker for scripts/dev-desktop.ts.
    if (isDev) console.log('[nuphos-dev] electron window opened')
  })
  win.on('focus', () => rememberAppWindowFocus(win))
  closeLastWindowToTray(win, () => !isAppQuitting() && appWindows.size < 2, showMainWindow)
  // Hidden to the tray, a window keeps running, so a voice call in it would keep the microphone.
  win.on('close', () => win.webContents.send('window:closing'))
  win.on('closed', () => forgetAppWindow(win))

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url).catch((e: unknown) => {
      console.error('[open-external]', url, e)
    })

    return { action: 'deny' }
  })

  guardFrames(win.webContents)

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[did-fail-load]', code, desc, url)
  })

  win.webContents.on('did-finish-load', () => {
    flushPendingDeepLinks(win)
  })

  // Flush queued deep links once the window regains focus.
  win.on('focus', () => {
    flushPendingDeepLinks(win)
  })

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return
    const key = input.key.toLowerCase()
    const code = input.code
    const commandOrControl = input.meta || input.control
    const modOnly =
      process.platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta
    // Session-menu combos (⌥⌘R, ⇧⌘A, …) match the physical key, and F6 has no
    // modifier at all, so they run before the bail-out below. F6 must leave a terminal.
    const sessionAction =
      sidebarShortcutAction(input, process.platform === 'darwin') ??
      windowShortcut(win.webContents, input)

    if (sessionAction) {
      event.preventDefault()
      win.webContents.send('app:shortcut', sessionAction)

      return
    }

    if (!commandOrControl || input.alt) return
    const zoomStep = modOnly ? zoomStepForKey(key) : null

    // Prevented here, so neither the page nor the View menu's accelerators see it too.
    if (zoomStep) {
      event.preventDefault()
      zoomForKey(win.webContents, zoomStep)

      return
    }

    // Prevent duplicate delivery from the matching macOS menu accelerator.
    const sendShortcut = (action: AppShortcut) => {
      event.preventDefault()
      win.webContents.send('app:shortcut', action)
    }

    if (input.shift && key === 'n') {
      event.preventDefault()
      createWindow(null)
    } else if (!input.shift && key === 'k' && modOnly) {
      sendShortcut('search-sessions')
    } else if (!input.shift && key === 'n') {
      sendShortcut('new-chat')
    } else if (!input.shift && key === 't') {
      sendShortcut('new-tab')
    } else if (!input.shift && key === 'w') {
      sendShortcut('close-tab')
    } else if (input.shift && (key === '[' || key === '{' || code === 'BracketLeft')) {
      sendShortcut('previous-tab')
    } else if (input.shift && (key === ']' || key === '}' || code === 'BracketRight')) {
      sendShortcut('next-tab')
    } else if (input.shift && (key === ',' || key === '<' || code === 'Comma')) {
      sendShortcut('open-team-settings')
    } else if (!input.shift && key === ',') {
      sendShortcut('open-settings')
    } else if (!input.shift && key === 'b') {
      sendShortcut('toggle-sidebar')
    } else if (input.shift && key === 'enter') {
      sendShortcut('toggle-dock-expanded')
    } else if (!input.shift && key === 'j' && modOnly) {
      sendShortcut('toggle-dock')
    } else if (!input.shift && (key === '/' || code === 'Slash')) {
      sendShortcut('shortcuts-help')
    } else if (input.shift && key === 't') {
      sendShortcut('reopen-closed-tab')
    } else if (!input.shift && /^[1-9]$/.test(key)) {
      sendShortcut(`select-tab-${key}` as AppShortcut)
    }
  })

  const startUrl = isDev ? process.env.VITE_DEV_SERVER_URL! : 'app://./index.html'

  win.loadURL(startUrl).catch((e: unknown) => {
    console.error('[load-url]', startUrl, e)
  })

  return win
}
