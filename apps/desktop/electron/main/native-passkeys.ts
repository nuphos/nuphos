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

export function serveNativePasskeys(browserSession: Session, native = load()): void {
  const supported = native?.supported() === true
  // macOS shows one passkey sheet at a time.
  let pending: { contents: WebContents; id: number } | null = null

  ipcMain.on('browser-passkey:native', (event) => {
    event.returnValue = supported && event.sender.session === browserSession
  })
  if (!native || !supported) return

  ipcMain.on('browser-passkey:native-abort', (event, id: unknown) => {
    if (pending?.contents === event.sender && pending.id === id) native.cancel()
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
    if (pending) return refused('NotAllowedError', 'A passkey request is already pending.')
    let request: string

    try {
      request = JSON.stringify(checkPasskeyRequest(frame.origin, raw))
    } catch (error) {
      if (error instanceof PasskeyRefusal) return refused(error.name, error.message)
      throw error
    }

    return new Promise<PasskeyReply>((resolve) => {
      // A page that leaves or closes takes its request with it.
      const leave = () => native.cancel()
      const finish = (reply: PasskeyReply) => {
        pending = null
        contents.off('did-navigate', leave)
        contents.off('destroyed', leave)
        resolve(reply)
      }

      pending = { contents, id }
      contents.on('did-navigate', leave)
      contents.on('destroyed', leave)
      try {
        native.request(window.getNativeWindowHandle(), request, (reply) => {
          finish(JSON.parse(reply) as PasskeyReply)
        })
      } catch (error) {
        console.warn('[passkeys] request failed:', error)
        finish(refused('NotAllowedError', 'The passkey request failed.'))
      }
    })
  })
}
