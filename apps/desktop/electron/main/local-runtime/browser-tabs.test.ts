import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { before, mock, test } from 'node:test'

import { exposeDockBrowserTabs } from '../../../src/app/workspace/store/dockBrowserTabs.ts'
import { createWorkspaceStore } from '../../../src/app/workspace/store/workspaceStore.ts'
import { createWorkspaceTab } from '../../../src/app/workspaceTabFactory.ts'

import type { BrowserCall } from './browser-stream.ts'
import type {
  opensHiddenPopups as OpensHiddenPopups,
  runBrowserCall as RunBrowserCall,
} from './browser-tabs.ts'

const app = new EventEmitter()
const browserSession = {}
/** The hand-backs the app reported to the server: route and body. */
const handBacks: { route: string; body: unknown }[] = []
const windows: Window[] = []
/** The main process's IPC listeners, by channel. */
const ipc = new Map<string, (event: unknown, ...args: unknown[]) => void>()
/** The dock tabs `show` focused, and the ones the agent closed. */
const focused: unknown[] = []
const closedDockTabs: unknown[] = []
/** The app window the user last focused, whose dock takes an agent's tabs. */
let appWindow: Window | null = null
let runBrowserCall: typeof RunBrowserCall
let opensHiddenPopups: typeof OpensHiddenPopups

// Bridge the main process to a real pane for the delayed show race.
let pane: ReturnType<typeof createWorkspaceStore> | undefined
let currentChat = ''

let nextId = 1

/** A tab's page, which loads whatever it is asked to and finishes when a test says so. */
class Page extends EventEmitter {
  readonly id = nextId++
  readonly sent: unknown[][] = []
  send(...args: unknown[]) {
    this.sent.push(args)
  }
  url = ''
  loading = false
  throttled = true
  /** Whether the page was painting freely when it was captured. */
  throttledAtCapture: boolean | undefined
  /** Whether its window was too, for a dock tab's page. */
  hostThrottledAtCapture: boolean | undefined
  /** What the page's script resolves to; never settles unless a test says so. */
  script = new Promise<unknown>(() => {})
  readonly session: unknown
  readonly hostWebContents: Page | null
  constructor(session: unknown, host: Page | null = null) {
    super()
    this.session = session
    this.hostWebContents = host
  }
  destroyed = false
  isDestroyed = () => this.destroyed
  getURL = () => this.url
  getTitle = () => ''
  isLoading = () => this.loading
  executeJavaScript = () => this.script
  getBackgroundThrottling = () => this.throttled
  setBackgroundThrottling = (throttled: boolean) => {
    this.throttled = throttled
  }
  capturePage = () => {
    this.throttledAtCapture = this.throttled
    this.hostThrottledAtCapture = this.hostWebContents?.throttled

    // Two pixels in premultiplied BGRA: one the page left clear, one half-covered in red.
    return Promise.resolve({
      isEmpty: () => false,
      getScaleFactors: () => [1],
      getSize: () => ({ width: 2, height: 1 }),
      toBitmap: () => Buffer.from([0, 0, 0, 0, 0, 0, 128, 128]),
    })
  }
  loadURL = (url: string) => {
    this.url = url
    this.loading = true

    return new Promise<void>(() => {})
  }
  finish(): void {
    this.loading = false
    this.emit('did-stop-loading')
  }
  destroy(): void {
    this.destroyed = true
    this.emit('destroyed')
  }
}

class Window extends EventEmitter {
  static readonly getAllWindows = () => windows
  visible = false
  destroyed = false
  readonly webContents: Page
  constructor(options: {
    show?: boolean
    opacity?: number
    webPreferences?: { session?: unknown }
  }) {
    super()
    this.webContents = new Page(options.webPreferences?.session)
    this.visible = options.show !== false
    if (typeof options.opacity === 'number') this.opacity = options.opacity
    windows.push(this)
  }
  isDestroyed = () => this.destroyed
  isMinimized = () => false
  restore() {}
  isVisible = () => this.visible
  show() {
    this.visible = true
  }
  hide() {
    this.visible = false
    this.emit('hide')
  }
  focus() {}
  opacity = 1
  setOpacity(opacity: number) {
    this.opacity = opacity
  }
  /** The user's close button. */
  close() {
    this.destroy()
  }
  destroy() {
    this.destroyed = true
    this.emit('closed')
    this.webContents.destroy()
  }
}

/** Each dock tab's page, by its workspace tab id, as the renderer opened it. */
const dockTabs = new Map<string, Page>()
/** The renderer calls `open` made, with the window each went to. */
const opens: { window: Window; args: unknown[] }[] = []

/** The app window's renderer: opens an agent's page in a dock tab, as `nuphosOpenAgentTab` does. */
function ask(window: Window, fn: string, args: unknown[]) {
  if (fn === 'nuphosShowAgentTab') {
    focused.push(args)
    if (pane)
      return Promise.resolve(
        globalThis.window.nuphosShowAgentTab?.(String(args[0]), String(args[1])),
      )

    return Promise.resolve(
      args[0] === 'background-chat' || args[0] === 'no-window-1' ? 'background' : 'visible',
    )
  }
  if (fn !== 'nuphosOpenAgentTab') return Promise.resolve(null)
  opens.push({ window, args })
  const page = new Page(browserSession, window.webContents)
  const tab = `dock-${String(page.id)}`

  dockTabs.set(tab, page)
  void page.loadURL(args[2] as string)

  return Promise.resolve({ tab, id: page.id })
}

before(async () => {
  mock.module('electron', {
    namedExports: {
      app,
      BrowserWindow: Window,
      // The JPEG of an image is its pixels, so a test reads what the agent would see.
      nativeImage: { createFromBitmap: (pixels: Buffer) => ({ toJPEG: () => pixels }) },
      ipcMain: {
        on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) =>
          ipc.set(channel, listener),
      },
      net: { request: () => ({}) },
      session: { fromPartition: () => browserSession },
      webContents: {
        getAllWebContents: () => [],
        fromId: (id: number) => [...dockTabs.values()].find((page) => page.id === id),
      },
    },
  })
  mock.module('../browser-extensions/manage.ts', {
    namedExports: { browserSession: () => browserSession },
  })
  mock.module('../windows.ts', {
    namedExports: {
      focusedAppWindow: () => appWindow,
      createWindow: (_restore: unknown, options: { hidden?: boolean }) => {
        appWindow = new Window({ show: !options.hidden })

        return appWindow
      },
    },
  })
  mock.module('./dock-mirror.ts', {
    namedExports: {
      ask,
      dockTabUrls: () => Promise.resolve([]),
      dockMirrorOf: () => ({ content: [] }),
      openDockTab: () => ({ content: [] }),
      focusDockTab: (call: { dockTab: string; session: string }) => {
        // Explicit focus navigates the renderer, as agent:focus-session does.
        currentChat = call.session
        pane?.actions.selectSession(call.session)
        focused.push(call)
        appWindow?.show()

        return Promise.resolve({ content: [{ type: 'text', text: call.dockTab }] })
      },
      closeDockTab: (call: { dockTab: string }) => {
        closedDockTabs.push(call)
        dockTabs.get(call.dockTab)?.destroy()

        return Promise.resolve({ content: [] })
      },
    },
  })
  mock.module('./download-notice.ts', { namedExports: { showDownloadNotice: () => {} } })
  mock.module('../../agent/http.ts', {
    namedExports: {
      callJson: (_method: string, route: string, body: unknown) => {
        handBacks.push({ route, body })

        return Promise.resolve({ ok: true })
      },
      teamQuery: (team?: string) => (team ? `?teamId=${team}` : ''),
    },
  })
  ;({ runBrowserCall, opensHiddenPopups } = await import('./browser-tabs.ts'))
  appWindow = new Window({})
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function textOf(result: Awaited<ReturnType<typeof RunBrowserCall>>): string {
  const [part] = result.content as { text: string }[]

  return part?.text ?? ''
}

/** The dock tab holding `page`. */
const dockTabOf = (page: Page) => [...dockTabs].find(([, p]) => p === page)?.[0] ?? ''

/** What the renderer tells the main process as the person comes to an agent's tab or leaves it. */
const onScreen = (page: Page, shown: boolean) =>
  ipc.get('browser:agentTabOnScreen')?.({}, dockTabOf(page), shown)

/** A tab `session` opened through `open`, loaded and idle, with its dock tab. */
async function opened(session = 's1', url = 'https://example.com/start') {
  const result = runBrowserCall({ action: 'open', team: 't1', session, url })

  await tick()
  const page = [...dockTabs.values()].at(-1)

  assert.ok(page)
  page.finish()
  await result

  return { page, dockTab: dockTabOf(page) }
}

/** The tab ids `session` lists. */
const listed = (session: string) =>
  runBrowserCall({ action: 'tabs', team: 't1', session }).then((result) =>
    (JSON.parse(textOf(result)) as { tab: number }[]).map((tab) => tab.tab),
  )

test('open loads the page in a dock tab of the window last focused, and opens no window of its own', async () => {
  const windowCount = windows.length
  let done = false
  const result = runBrowserCall({
    action: 'open',
    team: 't1',
    session: 's1',
    url: 'https://example.com',
  })

  void result.then(() => {
    done = true
  })
  await tick()
  const page = [...dockTabs.values()].at(-1)

  assert.ok(page)
  assert.deepEqual(opens.at(-1), { window: appWindow, args: ['s1', 't1', 'https://example.com'] })
  assert.equal(page.session, browserSession)
  assert.equal(windows.length, windowCount)
  assert.equal(done, false, 'the page is still loading')
  page.finish()
  assert.equal((JSON.parse(textOf(await result)) as { tab: number }).tab, page.id)
})

test('with no app window open, show raises the hidden window and replaces its restored conversation', async () => {
  const last = appWindow

  appWindow = null
  try {
    const { page, dockTab } = await opened('no-window-1')
    // The mocked createWindow sets it; TypeScript cannot see that through the await.
    const made = appWindow as Window | null

    assert.ok(made)
    assert.equal(opens.at(-1)?.window, made)
    assert.equal(made.visible, false)
    await runBrowserCall({ action: 'show', team: 't1', session: 'no-window-1', tab: page.id })
    assert.equal(made.visible, true)
    assert.deepEqual(made.webContents.sent, [
      ['agent:focus-session', { sessionId: 'no-window-1', teamId: 't1', dockTab }],
    ])
  } finally {
    appWindow = last
  }
})

test('a conversation sees and drives only the tabs it opened', async () => {
  const mine = await opened('own-a', 'https://example.com/mine')
  const theirs = await opened('own-b', 'https://example.com/theirs')

  assert.deepEqual(await listed('own-a'), [mine.page.id])
  assert.deepEqual(await listed('own-b'), [theirs.page.id])
  const result = await runBrowserCall({
    action: 'eval',
    team: 't1',
    session: 'own-a',
    tab: theirs.page.id,
    script: '1',
  })

  assert.equal(result.isError, true)
})

test('a call without a conversation is refused before it touches any tab', async () => {
  const { page } = await opened()
  const call = { action: 'eval', team: 't1', tab: page.id, script: '1' } as unknown as BrowserCall

  assert.equal((await runBrowserCall(call)).isError, true)
})

test('show brings the dock tab on screen and opens no new window', async () => {
  const { page, dockTab } = await opened('show-1')
  const windowCount = windows.length

  await runBrowserCall({ action: 'show', team: 't1', session: 'show-1', tab: page.id })
  assert.equal(windows.length, windowCount)
  assert.deepEqual(focused.at(-1), ['show-1', dockTab])
})

test('a delayed show leaves the current conversation in front', async () => {
  const { page, dockTab } = await opened('background-chat')
  const popup = new Window({ show: false })

  page.emit('did-create-window', popup)
  currentChat = 'other'

  const result = await runBrowserCall({
    action: 'show',
    team: 't1',
    session: 'background-chat',
    tab: page.id,
  })

  assert.equal(currentChat, 'other')
  assert.equal(popup.visible, false)
  assert.deepEqual(focused.at(-1), ['background-chat', dockTab])
  assert.match(JSON.stringify(result.content), /viewing another conversation/)
})

for (const path of [[], ['B'], ['B', 'C']]) {
  test(`a delayed agent show stays in A after ${['A', ...path].join(' → ')}`, async () => {
    const store = createWorkspaceStore()
    const globals = globalThis as unknown as { window?: Window }

    globals.window ??= {} as Window
    const unexpose = exposeDockBrowserTabs({ userId: 'u1', ...store })

    pane = store
    try {
      store.actions.selectSession('A', { teamId: 't1' })
      const { page, dockTab } = await opened('A')
      const tab = { ...createWorkspaceTab('t1'), id: dockTab, active: 'team.browser' }

      store.actions.openTabInSession('A', tab, { background: true })
      const pending = Promise.resolve().then(() =>
        runBrowserCall({ action: 'show', team: 't1', session: 'A', tab: page.id }),
      )

      for (const id of path) store.actions.selectSession(id)
      const before = store.getState()

      await pending
      const after = store.getState()

      assert.equal(after.sessionId, path.at(-1) ?? 'A')
      assert.equal(after.buckets.A?.dockOpen, true)
      assert.equal(after.buckets.A?.activeTabId, tab.id)
      for (const id of path) assert.equal(after.buckets[id], before.buckets[id])
      assert.equal(globalThis.window.nuphosShowAgentTab?.('B', tab.id), null)
    } finally {
      pane = undefined
      unexpose()
    }
  })
}

test("a Bot answering a chat opens, shows and closes its tab in that chat's dock, and hands back to itself", async () => {
  const result = runBrowserCall({
    action: 'open',
    team: 't1',
    session: 'bot-1',
    dock: 'bot-chat-1',
    url: 'https://example.com/sign-in',
  })

  await tick()
  const page = [...dockTabs.values()].at(-1)

  assert.ok(page)
  page.finish()
  await result
  const dockTab = dockTabOf(page)

  assert.deepEqual(opens.at(-1)?.args, ['bot-chat-1', 't1', 'https://example.com/sign-in'])
  // The Bot still lists and drives the tab as its own; the chat does not.
  assert.deepEqual(await listed('bot-1'), [page.id])
  assert.deepEqual(await listed('bot-chat-1'), [])
  await runBrowserCall({ action: 'show', team: 't1', session: 'bot-1', tab: page.id })
  assert.deepEqual(focused.at(-1), ['bot-chat-1', dockTab])
  handBacks.length = 0
  onScreen(page, true)
  onScreen(page, false)
  assert.deepEqual(handBacks, [
    { route: '/agent/conversations/bot-1/browser/hand-back?teamId=t1', body: { tab: page.id } },
  ])
  await runBrowserCall({ action: 'close', team: 't1', session: 'bot-1', tab: page.id })
  assert.deepEqual(closedDockTabs.at(-1), {
    action: 'close',
    session: 'bot-chat-1',
    team: 't1',
    dockTab,
  })
})

test('leaving or closing a shown tab hands the browser back once; leaving an unshown one never', async () => {
  const left = await opened('hand-back-1')
  const closed = await opened('hand-back-2')

  handBacks.length = 0
  // The person may look at the agent's tab before it asks them to; that is no hand-back.
  onScreen(left.page, true)
  onScreen(left.page, false)
  assert.deepEqual(handBacks, [])
  for (const { page } of [left, closed]) {
    await runBrowserCall({ action: 'show', team: 't1', session: 'hand-back-1', tab: page.id })
    await runBrowserCall({ action: 'show', team: 't1', session: 'hand-back-2', tab: page.id })
  }
  onScreen(left.page, true)
  onScreen(left.page, false)
  onScreen(left.page, true)
  onScreen(left.page, false)
  // Closing the dock tab takes its pane off screen, then ends its page.
  onScreen(closed.page, true)
  onScreen(closed.page, false)
  closed.page.destroy()
  assert.deepEqual(handBacks, [
    {
      route: '/agent/conversations/hand-back-1/browser/hand-back?teamId=t1',
      body: { tab: left.page.id },
    },
    {
      route: '/agent/conversations/hand-back-2/browser/hand-back?teamId=t1',
      body: { tab: closed.page.id },
    },
  ])
})

test('a shown tab whose window closes or hides hands the browser back', async () => {
  const handBacksOf = (session: string) =>
    handBacks.filter(({ route }) => route.includes(`/${session}/`)).length
  const gone = await opened('window-gone-1')

  await runBrowserCall({ action: 'show', team: 't1', session: 'window-gone-1', tab: gone.page.id })
  onScreen(gone.page, true)
  // Closing one of several windows ends its dock pages; the renderer never reports leaving them.
  gone.page.destroy()
  assert.equal(handBacksOf('window-gone-1'), 1)

  const hidden = await opened('window-hidden-1')

  await runBrowserCall({
    action: 'show',
    team: 't1',
    session: 'window-hidden-1',
    tab: hidden.page.id,
  })
  onScreen(hidden.page, true)
  // Closing the last window on a Mac hides it, with the tab still active in its dock.
  appWindow?.hide()
  try {
    assert.equal(handBacksOf('window-hidden-1'), 1)
    assert.equal(opensHiddenPopups(hidden.page as never), true)
  } finally {
    appWindow?.show()
  }
  assert.equal(opensHiddenPopups(hidden.page as never), false)
  appWindow?.hide()
  appWindow?.show()
  assert.equal(handBacksOf('window-hidden-1'), 1)
})

test("the agent's own close ends its dock tab and hands nothing back", async () => {
  const { page, dockTab } = await opened('close-1')

  await runBrowserCall({ action: 'show', team: 't1', session: 'close-1', tab: page.id })
  onScreen(page, true)
  handBacks.length = 0
  await runBrowserCall({ action: 'close', team: 't1', session: 'close-1', tab: page.id })
  onScreen(page, false)
  assert.deepEqual(closedDockTabs.at(-1), {
    action: 'close',
    session: 'close-1',
    team: 't1',
    dockTab,
  })
  assert.deepEqual(handBacks, [])
  assert.deepEqual(await listed('close-1'), [])
})

test("an agent tab's popups open hidden only while the person is not looking at the tab", async () => {
  const { page } = await opened('popup-place-1')

  assert.equal(opensHiddenPopups(page as never), true)
  onScreen(page, true)
  assert.equal(opensHiddenPopups(page as never), false)
  onScreen(page, false)
  assert.equal(opensHiddenPopups(page as never), true)
  // The user's own dock tabs are not the agent's to hide.
  assert.equal(opensHiddenPopups(new Page(browserSession) as never), false)
})

test("a hidden tab's popup is the conversation's tab too: unseen, driven, and shown with its tab", async () => {
  const { page } = await opened('popup-1')
  // webview-guard.ts opens a hidden tab's popup hidden and transparent.
  const popup = new Window({ show: false, opacity: 0, webPreferences: { session: browserSession } })

  page.emit('did-create-window', popup)
  assert.deepEqual(await listed('popup-1'), [page.id, popup.webContents.id])
  // Its first paint stays unseen too, so the agent can capture and drive the sign-in page.
  popup.emit('ready-to-show')
  assert.deepEqual([popup.visible, popup.opacity], [false, 1])
  popup.webContents.script = Promise.resolve('signed in')
  const result = await runBrowserCall({
    action: 'eval',
    team: 't1',
    session: 'popup-1',
    tab: popup.webContents.id,
    script: 'document.title',
  })

  assert.equal(textOf(result), 'signed in')
  // Showing the tab brings the popup it opened on screen with it, and any popup that one opened.
  const nested = new Window({
    show: false,
    opacity: 0,
    webPreferences: { session: browserSession },
  })

  popup.webContents.emit('did-create-window', nested)
  await runBrowserCall({ action: 'show', team: 't1', session: 'popup-1', tab: page.id })
  assert.deepEqual([popup.visible, nested.visible], [true, true])
  nested.destroy()
  // A sign-in popup closes itself when done; its opener waits for that.
  popup.close()
  assert.deepEqual(await listed('popup-1'), [page.id])
})

test('a screenshot lets the hidden page and its window paint freely only while it is captured', async () => {
  const { page } = await opened('shot-1')
  const result = await runBrowserCall({
    action: 'screenshot',
    team: 't1',
    session: 'shot-1',
    tab: page.id,
  })

  assert.equal(result.isError, undefined)
  // A hidden or covered window throttles the pages in it too, and they stop painting (#5664).
  assert.deepEqual([page.throttledAtCapture, page.hostThrottledAtCapture], [false, false])
  assert.deepEqual([page.throttled, page.hostWebContents?.throttled], [true, true])
})

test('a screenshot shows the page on white where it paints nothing, as a browser does', async () => {
  const { page } = await opened('shot-2')
  const result = await runBrowserCall({
    action: 'screenshot',
    team: 't1',
    session: 'shot-2',
    tab: page.id,
  })
  const [image] = result.content as { data: string }[]

  // A dock tab's webview is see-through there, which a JPEG would turn black.
  assert.deepEqual(
    [...Buffer.from(image?.data ?? '', 'base64')],
    [255, 255, 255, 255, 127, 127, 255, 255],
  )
})

test('eval settles when its script navigates the tab to a new document', async () => {
  const { page } = await opened()
  const result = runBrowserCall({
    action: 'eval',
    team: 't1',
    session: 's1',
    tab: page.id,
    script: 'click()',
  })

  await tick()
  page.emit('did-navigate', {}, 'https://example.com/edit')
  // The stream turns a rejected call into an error result for the agent.
  await assert.rejects(result, /navigated to https:\/\/example\.com\/edit/)
})

test('eval still answers when its click starts a download instead of a new page (#3299)', async () => {
  const { page } = await opened()
  let answer = (_value: unknown) => {}

  page.script = new Promise((resolve) => {
    answer = resolve
  })
  const result = runBrowserCall({
    action: 'eval',
    team: 't1',
    session: 's1',
    tab: page.id,
    script: 'clickDownloadLink()',
  })

  await tick()
  // Chromium starts a navigation for the link, then turns it into a download: no commit.
  page.emit('did-start-navigation', {
    url: 'https://example.com/file',
    isMainFrame: true,
    isSameDocument: false,
  })
  answer('clicked')
  assert.equal(textOf(await result), 'clicked')
})

test('eval keeps waiting through a client-side route change', async () => {
  const { page } = await opened()

  page.script = new Promise((resolve) => setTimeout(resolve, 10, 'edit page'))
  const result = runBrowserCall({
    action: 'eval',
    team: 't1',
    session: 's1',
    tab: page.id,
    script: 'route()',
  })

  page.emit('did-start-navigation', {
    url: 'https://example.com/edit',
    isMainFrame: true,
    isSameDocument: true,
  })
  assert.equal(textOf(await result), 'edit page')
})

test('eval fails after the call timeout when the page never answers', async (t) => {
  const { page } = await opened()

  t.mock.timers.enable({ apis: ['setTimeout'] })
  const result = runBrowserCall({
    action: 'eval',
    team: 't1',
    session: 's1',
    tab: page.id,
    script: 'hang()',
  })

  t.mock.timers.tick(30_000)
  await assert.rejects(result, /did not finish within 30s/)
})
