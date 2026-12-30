import { signedIn, stillCurrent } from './account-request.ts'
import { authSession } from './auth-session.ts'
import { dialBackend } from './backend-socket.ts'
import { desktopPath } from './runtime-desktop-path.ts'
import { onPageGone } from './page-owner.ts'

import type { DesktopTarget, RuntimeDesktopEvent } from '../src/api/local-terminal-types.ts'
import type { WebContents } from 'electron'

type Session = { owner: WebContents; socket: WebSocket; release: () => void }

/** RFB client messages are small; a control frame smaller. */
const MAX_INPUT_CHARS = 64 * 1024

/**
 * The main process holds the authenticated socket of each desktop view, as it
 * does for runtime terminals; the renderer sees frames by view id and feeds its
 * viewer through them. The backend sends the desktop's bytes as binary; input stays
 * base64 text.
 */
export class RuntimeDesktopSessions {
  private readonly sessions = new Map<string, Session>()
  private get(owner: WebContents, id: string) {
    const session = this.sessions.get(id)

    if (session && session.owner !== owner) throw new Error('Desktop belongs to another window')

    return session
  }
  async start(owner: WebContents, id: string, target: DesktopTarget): Promise<void> {
    if (this.get(owner, id)) return
    if (this.sessions.size >= 8) throw new Error('Close a desktop before opening another one.')
    const account = await signedIn().catch(() => null)

    if (!account) throw new Error('Signed out')
    stillCurrent(account)
    const url = new URL(
      `/teams/${encodeURIComponent(target.teamId)}/runtime-desktop/${desktopPath(target.sessionId)}/${String(target.display)}`,
      account.api,
    )

    if (target.deviceId) url.searchParams.set('device', target.deviceId)
    url.searchParams.set('binary', '1')

    let refused: { refused?: number; reason?: string } = {}
    const socket = dialBackend(
      url,
      { authorization: `Bearer ${account.token}` },
      (status, reason) => {
        refused = { refused: status, reason }
      },
    )

    socket.binaryType = 'arraybuffer'
    const send = (event: RuntimeDesktopEvent) => {
      if (!owner.isDestroyed()) owner.send('runtime-desktop:event', event)
    }

    this.sessions.set(id, {
      owner,
      socket,
      release: onPageGone(owner, () => this.close(owner, id)),
    })
    socket.addEventListener('open', () => send({ id, type: 'open' }))
    socket.addEventListener('message', (event) => {
      send({ id, type: 'data', data: event.data as string | ArrayBuffer })
    })
    socket.addEventListener('close', () => {
      this.close(owner, id)
      send({ id, type: 'close', ...refused })
    })
    socket.addEventListener('error', () => socket.close())
  }
  input(owner: WebContents, id: string, data: string) {
    if (data.length > MAX_INPUT_CHARS) throw new Error('Desktop input is too large')
    this.get(owner, id)?.socket.send(data)
  }
  close(owner: WebContents, id: string) {
    const session = this.get(owner, id)

    if (!session) return
    this.sessions.delete(id)
    session.release()
    session.socket.close()
  }
  closeAll() {
    for (const [id, session] of this.sessions) this.close(session.owner, id)
  }
}
export const runtimeDesktops = new RuntimeDesktopSessions()
// An authenticated socket must never survive a Desktop account/session transition.
authSession.subscribe(() => runtimeDesktops.closeAll())
