import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { app, BrowserWindow, session } from 'electron'

import { guardBrowserDownloads } from './browser-downloads.ts'
import { CHANGELOG_PAGE_PREFIX } from './changelog-feed.ts'
import { saveAgentDownload } from './local-runtime/agent-downloads.ts'
import { opensHiddenPopups } from './local-runtime/browser-tabs.ts'
import { openExternal } from './open-external.ts'

function isHttp(url: string) {
  return /^https?:\/\//i.test(url)
}

/** Sign-in pages that report back to their opener even when opened without window features. */
const SIGN_IN_HOSTS = ['accounts.google.com', 'appleid.apple.com', 'login.microsoftonline.com']

/**
 * A popup the page needs as a real window: one asked for with window features
 * (Google, Apple and Microsoft sign-in all do), or a known sign-in page. It
 * keeps `window.opener`, which a page loaded in place has lost.
 */
function isPopup(url: string, disposition: string) {
  if (disposition === 'new-window') return true
  const { hostname, pathname } = new URL(url)

  return (
    SIGN_IN_HOSTS.includes(hostname) || (hostname === 'github.com' && pathname.startsWith('/login'))
  )
}

/**
 * A popup sits above the window that opened it. The popup of an agent's tab the person is not
 * looking at, or of a hidden window, stays hidden instead, as a tab of its own (browser-tabs.ts),
 * until it or its tab is shown; transparent until its first paint, so it never flashes.
 */
function popupPlacement(opener: BrowserWindow | null, hidden: boolean) {
  return hidden || opener?.isVisible() === false
    ? { show: false, opacity: 0 }
    : { parent: opener ?? undefined }
}

function openExternally(url: string) {
  openExternal(url).catch((e: unknown) => {
    console.error('[open-external]', url, e)
  })
}

/** What `navigator.clipboard.writeText` asks for; Chrome grants it without a prompt. */
const CLIPBOARD_WRITE = 'clipboard-sanitized-write'

const isExtensionPage = (url: string) => url.startsWith('chrome-extension://')

/**
 * Browser guests use one isolated persistent session, shared by the user's tabs
 * and the ones agents open. The reader stays restricted.
 */
export function initWebviewGuard() {
  const browserSession = session.fromPartition('persist:browser')

  // Remote pages cannot gain device, clipboard-read, or other permissions implicitly.
  // Keep both paths denied until the browser has an explicit permission UI. The one
  // exception is writing to the clipboard, which Chrome grants every page so a
  // "Copy" button works: it needs a click and never reveals what is on the clipboard.
  browserSession.setPermissionCheckHandler(
    (_contents, permission) => permission === CLIPBOARD_WRITE,
  )
  browserSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === CLIPBOARD_WRITE),
  )
  browserSession.setDevicePermissionHandler(() => false)
  const trackDownloads = guardBrowserDownloads(browserSession, saveAgentDownload)

  // Sites that remember a trusted browser (Apple ID) bind it to the user agent, so drop the
  // app and Electron tokens that change with every release and present plain Chrome.
  browserSession.setUserAgent(
    browserSession
      .getUserAgent()
      .replace(/ ([^\s/()]+)\/\S+/g, (token, product: string) =>
        ['AppleWebKit', 'Chrome', 'Safari'].includes(product) ? token : '',
      ),
  )
  // Google sign-in also rejects a page whose `window.chrome` lacks Chrome's own members.
  browserSession.registerPreloadScript({
    id: 'nuphos-browser-chrome-object',
    type: 'frame',
    // Built next to the app's own preload in dist-electron.
    filePath: path.join(path.dirname(fileURLToPath(import.meta.url)), 'browser-preload.cjs'),
    matches: ['http://*/*', 'https://*/*'],
  })

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event, webPreferences, params) => {
      const allowed =
        params.partition === 'persist:browser'
          ? isHttp(params.src)
          : params.src.startsWith(CHANGELOG_PAGE_PREFIX)

      if (!allowed) {
        event.preventDefault()

        return
      }
      delete webPreferences.preload
      webPreferences.nodeIntegration = false
      webPreferences.nodeIntegrationInSubFrames = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      webPreferences.webSecurity = true
    })

    // Session identity remains stable during redirects and failed navigation.
    const browser = contents.session === browserSession

    if (browser) trackDownloads(contents)
    // Extension popups and pages are windows of their own in the user's session; Dock tabs never
    // show extension pages.
    const extensionHost = contents.session === browserSession && contents.getType() !== 'webview'

    // Browser popups are windows in the browser session and get the same guard.
    if (contents.getType() !== 'webview' && !browser) return
    const guardNavigation = (event: Electron.Event, url: string) => {
      if (extensionHost && isExtensionPage(url)) return
      if (browser ? isHttp(url) : url.startsWith(CHANGELOG_PAGE_PREFIX)) return
      event.preventDefault()
      if (!browser) openExternally(url)
    }

    contents.setWindowOpenHandler(({ url, disposition }) => {
      // A link in an extension's page opens in a new window, as in Chrome, not over the page.
      if (
        (browser && isHttp(url) && isPopup(url, disposition)) ||
        (extensionHost &&
          isExtensionPage(contents.getURL()) &&
          (isHttp(url) || isExtensionPage(url)))
      )
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            ...popupPlacement(
              BrowserWindow.fromWebContents(contents.hostWebContents ?? contents),
              opensHiddenPopups(contents),
            ),
            autoHideMenuBar: true,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
          },
        }
      if (browser && isHttp(url))
        void contents.loadURL(url).catch(() => {
          // The guest's did-fail-load event displays navigation failures.
        })
      else if (!browser) openExternally(url)

      return { action: 'deny' }
    })
    // A popup outliving its tab has no page left to sign in.
    contents.on('did-create-window', (popup) => {
      contents.once('destroyed', () => {
        if (!popup.isDestroyed()) popup.close()
      })
    })
    contents.on('will-navigate', guardNavigation)
    contents.on('will-redirect', guardNavigation)
  })
}
