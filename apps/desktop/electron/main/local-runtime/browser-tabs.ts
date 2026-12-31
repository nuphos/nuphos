import path from 'node:path'

import { app, ipcMain, webContents } from 'electron'

import { raiseWindow } from '../../window-raise.ts'
import { createWindow, focusedAppWindow } from '../windows.ts'

import { saveDownloadsOf, withDownloadNews } from './agent-downloads.ts'
import { handBack } from './browser-hand-back.ts'
import { describe, loaded, LOAD_TIMEOUT_MS, onPage, onWhite, unthrottled } from './browser-page.ts'
import { startRecording, stopRecording } from './browser-recording.ts'
import { openVideoWindow } from './browser-video-window.ts'
import { failed } from './cua-result.ts'
import { ask, closeDockTab, dockMirrorOf, focusDockTab, openDockTab } from './dock-mirror.ts'
import { proxyFetch } from './dock-proxy.ts'
import { showDownloadNotice } from './download-notice.ts'

import type { BrowserCall } from './browser-stream.ts'
import type { CuaToolResult } from './cua-result.ts'
import type { BrowserWindow, WebContents } from 'electron'

/** How long a window's workspace may take to come up and take a new tab. */
const HOST_TIMEOUT_MS = 30_000
/** How long the renderer may take to open a tab and attach its page. */
const ATTACH_TIMEOUT_MS = 20_000

const isHttp = (url: string | undefined): url is string =>
  url !== undefined && /^https?:\/\//i.test(url)

const text = (value: unknown): CuaToolResult => ({
  content: [
    {
      type: 'text',
      text: typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2),
    },
  ],
})

type Tab = {
  /** The conversation that drives it and is woken when the person hands it back. */
  conversation: string
  /** The conversation whose dock holds it: the Bot's chat that asked for it, else its own. */
  dock: string
  team: string
  /** Where its download notices show: the app window of its dock, or its own as a popup. */
  window: BrowserWindow
  /** The dock tab holding it; a popup has none. */
  dockTab?: string
  opener?: WebContents
}

/** An agent can only drive tabs it opened in its own conversation. */
const tabs = new Map<WebContents, Tab>()

/** The agents' dock tabs the person has on screen now. */
const onScreen = new Set<string>()
/** The shown dock tabs whose agent waits for the person to leave them, with how to wake it. */
const awaited = new Map<string, () => void>()
/** The app windows whose hiding, which the renderer never reports, wakes the agents waiting there. */
const hideWatched = new WeakSet<BrowserWindow>()

/** The person left a dock tab, or its window closed or hid: wakes its agent if it waits for that. */
function left(dockTab: string): void {
  awaited.get(dockTab)?.()
  awaited.delete(dockTab)
}

// The renderer reports the person coming to an agent's dock tab and leaving it, which closing it does too.
ipcMain.on('browser:agentTabOnScreen', (_event, tab: unknown, shown: unknown) => {
  if (typeof tab !== 'string') return
  if (shown === true) {
    onScreen.add(tab)

    return
  }
  onScreen.delete(tab)
  left(tab)
})

/** Whether the popups `contents` opens stay hidden: it is an agent's tab the person is not looking at. */
export function opensHiddenPopups(contents: WebContents): boolean {
  const tab = tabs.get(contents)

  return tab?.dockTab !== undefined && !(onScreen.has(tab.dockTab) && tab.window.isVisible())
}

/** The browser tabs this conversation opened. */
function browserTabs(conversation: string): WebContents[] {
  return [...tabs].flatMap(([contents, tab]) =>
    tab.conversation === conversation ? [contents] : [],
  )
}

/**
 * Makes `contents` one of a conversation's tabs. A popup its page opens is one too,
 * hidden with it (webview-guard.ts), so the agent drives it like any tab and it
 * comes on screen with its opener.
 */
function track(contents: WebContents, tab: Tab): void {
  tabs.set(contents, tab)
  // Its downloads are saved with no save dialog, which the agent could not answer, where the
  // person looks for downloads, and a notice in the window tells them.
  saveDownloadsOf(
    contents,
    tab.conversation,
    () => app.getPath('downloads'),
    (file, state) => showDownloadNotice(tab.window, file, state),
  )
  contents.once('destroyed', () => {
    tabs.delete(contents)
    if (tab.dockTab) left(tab.dockTab)
  })
  if (tab.dockTab && !hideWatched.has(tab.window))
    tab.window.on('hide', () => {
      for (const other of tabs.values())
        if (other.window === tab.window && other.dockTab) left(other.dockTab)
    })
  hideWatched.add(tab.window)
  contents.on('did-create-window', (popup) => {
    // Never shown just to hide again: a window flashed this way may never paint, so its page can
    // never be captured (#4305).
    popup.once('ready-to-show', () => popup.setOpacity(1))
    track(popup.webContents, {
      conversation: tab.conversation,
      dock: tab.dock,
      team: tab.team,
      window: popup,
      opener: contents,
    })
  })
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** With no window open, create a hidden host. It may restore an unrelated chat until show. */
async function openTab(url: string, conversation: string, dock: string, team: string) {
  const window = focusedAppWindow() ?? createWindow(undefined, { hidden: true })
  const deadline = Date.now() + HOST_TIMEOUT_MS

  for (;;) {
    // A window still loading, or signed out, has no workspace to answer yet.
    const opened = await ask<{ tab: string; id: number }>(
      window,
      'nuphosOpenAgentTab',
      [dock, team, url],
      ATTACH_TIMEOUT_MS,
    )
    const contents = opened && webContents.fromId(opened.id)

    if (opened && contents) {
      track(contents, { conversation, dock, team, window, dockTab: opened.tab })

      return contents
    }
    if (window.isDestroyed() || Date.now() > deadline) return null
    await delay(500)
  }
}

/**
 * Puts a tab on screen, with the sign-in popups its page opened, and theirs, above it. Fails
 * if the person closed its dock tab or moved it out of the conversation's dock.
 */
async function show(contents: WebContents, tab: Tab): Promise<CuaToolResult | undefined> {
  const { conversation, dock, team, dockTab } = tab

  if (dockTab) {
    const visibility = await ask<'visible' | 'background'>(tab.window, 'nuphosShowAgentTab', [
      dock,
      dockTab,
    ])

    if (!visibility || tab.window.isDestroyed()) return failed('The tab is no longer in this dock.')
    awaited.set(dockTab, () => handBack(team, conversation, contents.id))
    if (visibility === 'background' && tab.window.isVisible())
      return text('The tab is ready in its dock. The person is viewing another conversation.')
    if (visibility === 'background')
      tab.window.webContents.send('agent:focus-session', { sessionId: dock, teamId: team, dockTab })
  }
  raiseWindow(tab.window)
  for (const [popup, popupTab] of tabs)
    if (popupTab.opener === contents) await show(popup, popupTab)
}

/** Ends a tab: its dock tab, or its popup window. */
async function close(contents: WebContents, tab: Tab): Promise<void> {
  if (!tab.dockTab) {
    tab.window.destroy()

    return
  }
  awaited.delete(tab.dockTab)
  await closeDockTab({ action: 'close', session: tab.dock, team: tab.team, dockTab: tab.dockTab })
  // A dock tab the renderer no longer has still leaves the agent's list.
  tabs.delete(contents)
}

/** Runs one `local_browser` action against the workspace's browser tabs. */
export async function runBrowserCall(call: BrowserCall): Promise<CuaToolResult> {
  // Without a conversation, tabs nobody opened (the app's own renderer included) would match.
  if (!call.session) return failed('session is required.')
  if (call.action === 'tabs')
    return withDownloadNews(call.session, text(browserTabs(call.session).map(describe)))
  if (call.action === 'dock') return dockMirrorOf(call)
  if (call.action === 'focus') return focusDockTab(call)
  // The iPhone closes a dock tab by its workspace id; an agent closes its own tab.
  if (call.action === 'close' && call.dockTab !== undefined) return closeDockTab(call)
  if (call.action === 'dock_open') return openDockTab(call)
  if (call.action === 'fetch') return proxyFetch(call)
  if (call.action === 'open') {
    if (!isHttp(call.url)) return failed('url must be an http(s) URL.')
    const contents = await openTab(call.url, call.session, call.dock ?? call.session, call.team)

    if (!contents)
      return failed(
        'No Nuphos window could open the tab. Nuphos Desktop needs a window signed in to this team.',
      )
    await loaded(contents)

    return text(describe(contents))
  }
  const contents = browserTabs(call.session).find((c) => c.id === call.tab)
  const tab = contents && tabs.get(contents)

  if (!contents || !tab)
    return failed(
      `Tab ${String(call.tab)} is not one this conversation opened; list its tabs with action "tabs".`,
    )
  if (call.action === 'navigate') {
    const { url } = call

    if (!isHttp(url)) return failed('url must be an http(s) URL.')
    // A failed load still leaves the tab on its error page, which `describe` reports.
    await unthrottled(contents, () =>
      onPage(contents, contents.loadURL(url), { ms: LOAD_TIMEOUT_MS }),
    ).catch(() => {})

    return text(describe(contents))
  }
  if (call.action === 'eval') {
    if (!call.script) return failed('script is required.')
    // A user gesture lets the script click through what only a real click may open.
    const { script } = call
    const value: unknown = await unthrottled(contents, async () => {
      const result: unknown = await onPage(contents, contents.executeJavaScript(script, true), {
        untilNavigation: true,
      })

      await loaded(contents)

      return result
    })

    return withDownloadNews(call.session, text(value === undefined ? 'undefined' : value))
  }
  if (call.action === 'show') {
    const missing = await show(contents, tab)

    if (missing) return missing

    return text(
      `Tab ${String(contents.id)} is on this computer's screen; the person leaving or closing it wakes you.`,
    )
  }
  if (call.action === 'close') {
    await close(contents, tab)

    return text(`Closed tab ${String(contents.id)}.`)
  }
  if (call.action === 'record_start') {
    // A recorded page keeps running at full speed until record_stop.
    contents.setBackgroundThrottling(false)
    await startRecording(contents, call.video ? openVideoWindow : undefined)

    return text(`Recording tab ${String(contents.id)}. Use the page, then call record_stop.`)
  }
  if (call.action === 'record_stop') {
    contents.setBackgroundThrottling(true)

    return text(
      await stopRecording(contents, {
        dir: path.join(app.getPath('userData'), 'har'),
        creator: { name: 'Nuphos Desktop', version: app.getVersion() },
      }),
    )
  }
  const image = await unthrottled(contents, () => onPage(contents, contents.capturePage()))

  if (image.isEmpty())
    return failed('The tab painted nothing to capture. eval still reads its page.')

  return {
    content: [
      { type: 'image', mimeType: 'image/jpeg', data: onWhite(image).toJPEG(80).toString('base64') },
      { type: 'text', text: JSON.stringify(describe(contents)) },
    ],
  }
}
