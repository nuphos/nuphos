// Serves the in-app browser's passkey requests through macOS's passkey sheet.
import { createRequire } from 'node:module'
import path from 'node:path'

import { app, BrowserWindow, ipcMain } from 'electron'

import { checkPasskeyRequest, PasskeyRefusal } from './passkey-request-check.ts'

import type { Session, WebContents } from 'electron'

export type NativePasskeys = {
  supported(): boolean
  request(window: Buffer, request: string, done: (reply: string) => void): void
  cancel(): void
}

export type PasskeyReply = { credential?: unknown; error?: { name: string; message: string } }

function load(): NativePasskeys | null {
  if (process.platform !== 'darwin') return null
  try {
    const file = app.isPackaged
      ? path.join(process.resourcesPath, 'native/passkeys.node')
      : path.join(app.getAppPath(), 'build/native/passkeys.node')

    return createRequire(import.meta.url)(file) as NativePasskeys
  } catch (error) {
    console.warn('[passkeys] native bridge unavailable:', error)

    return null
  }
}

const refused = (name: string, message: string): PasskeyReply => ({ error: { name, message } })

// The page cannot tell this itself: a Dock tab kept painting off screen is laid out fully
// transparent, so it counts as visible there. Its host page knows. No answer means no.
async function onScreen(contents: WebContents): Promise<boolean> {
  const host = contents.hostWebContents

  if (!host) return true
  const script = `[...document.querySelectorAll('webview')].some((view) => {
    try {
      return view.getWebContentsId() === ${contents.id} && view.checkVisibility({ opacityProperty: true })
    } catch {
      return false
    }
  })`
  let timer: ReturnType<typeof setTimeout> | undefined
  const silent = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, 2000, false)
  })

  try {
    return (await Promise.race([host.executeJavaScript(script), silent])) === true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export function serveNativePasskeys(browserSession: Session, native = load()): void {
  const supported = native?.supported() === true
  // macOS shows one passkey sheet at a time.
  let pending: { contents: WebContents; id: number; cancel: () => void } | null = null

  ipcMain.on('browser-passkey:native', (event) => {
    event.returnValue = supported && event.sender.session === browserSession
  })
  if (!native || !supported) return

  ipcMain.on('browser-passkey:native-abort', (event, id: unknown) => {
    if (pending?.contents === event.sender && pending.id === id) pending.cancel()
  })
  ipcMain.handle('browser-passkey:native-request', (event, id: unknown, raw: unknown) => {
    const contents = event.sender
    const frame = event.senderFrame
    // A Dock tab is a guest, so its sheet belongs to the window that hosts it.
    const window = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents)

    if (contents.session !== browserSession || !window || typeof id !== 'number')
      return refused('NotAllowedError', 'Passkeys are not available here.')
    if (!frame || frame !== contents.mainFrame)
      return refused('NotAllowedError', 'Passkeys are not available in frames.')
    if (!window.isFocused())
      return refused('NotAllowedError', 'The page needs to be on screen to use a passkey.')
    if (pending) return refused('NotAllowedError', 'A passkey request is already pending.')
    let request: string

    try {
      request = JSON.stringify(checkPasskeyRequest(frame.origin, raw))
    } catch (error) {
      if (error instanceof PasskeyRefusal) return refused(error.name, error.message)
      throw error
    }

    return new Promise<PasskeyReply>((resolve) => {
      let settled = false
      const finish = (reply: PasskeyReply) => {
        if (settled) return
        settled = true
        pending = null
        contents.off('did-navigate', cancel)
        contents.off('destroyed', cancel)
        resolve(reply)
      }
      // Settles at once, so the page's next request is not refused while the sheet closes.
      // A page that leaves or closes takes its request with it.
      const cancel = () => {
        native.cancel()
        finish(refused('NotAllowedError', 'The operation was cancelled.'))
      }

      pending = { contents, id, cancel }
      contents.on('did-navigate', cancel)
      contents.on('destroyed', cancel)
      // The slot is claimed first, so nothing else starts while the host page answers.
      void onScreen(contents).then((shown) => {
        // Aborted, navigated away or closed while we asked.
        if (settled) return
        if (!shown)
          return finish(
            refused('NotAllowedError', 'The page needs to be on screen to use a passkey.'),
          )
        try {
          native.request(window.getNativeWindowHandle(), request, (reply) => {
            // A cancelled request answers late; that answer finds it settled.
            finish(JSON.parse(reply) as PasskeyReply)
          })
        } catch (error) {
          console.warn('[passkeys] request failed:', error)
          finish(refused('NotAllowedError', 'The passkey request failed.'))
        }
      })
    })
  })
}
