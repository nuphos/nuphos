import type { BrowserWindow } from 'electron'

export const TITLEBAR_ROW_H = 44 // CSS px at 100% (App.tsx and Sidebar.tsx)
// The workspace sheets sit one inset in from the window edge (`--sheet-inset` in
// index.css), so the title-bar row starts that much lower too.
export const TITLEBAR_TOP_INSET = 8
// Windows and Linux: the strip above the sheets that holds the caption buttons
// (`--title-strip` in index.css), in CSS px at 100%.
export const TITLE_STRIP_H = 36

type OverlayState = { dark: boolean; zoomFactor?: number }

function overlayOptions({ dark, zoomFactor = 1 }: OverlayState) {
  return {
    color: '#00000000',
    // The secondary text color of each theme, like the icons across the strip.
    symbolColor: dark ? '#b8b4ad' : '#5c5852',
    // The OS draws the buttons in window px, which page zoom does not scale.
    height: Math.round(TITLE_STRIP_H * zoomFactor),
  }
}

export function titleBarOverlayFor(platform: NodeJS.Platform, state: OverlayState) {
  return platform !== 'darwin' ? { titleBarOverlay: overlayOptions(state) } : {}
}

// What each window's caption buttons last got. Setting an overlay on a window
// made without one throws, so only windows registered here are updated.
const applied = new WeakMap<BrowserWindow, string>()

export function trackTitleBarOverlay(win: BrowserWindow, platform: NodeJS.Platform) {
  if (platform !== 'darwin') applied.set(win, '')
}

/** Match a window's caption buttons to the current theme and page zoom. */
export function syncTitleBarOverlay(win: BrowserWindow, dark: boolean) {
  const last = applied.get(win)

  if (last === undefined || win.isDestroyed()) return
  const options = overlayOptions({ dark, zoomFactor: win.webContents.getZoomFactor() })
  const next = JSON.stringify(options)

  // Every resize reports the zoom, so most calls change nothing.
  if (next === last) return
  applied.set(win, next)
  win.setTitleBarOverlay(options)
}
