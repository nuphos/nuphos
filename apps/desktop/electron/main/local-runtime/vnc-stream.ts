import { existsSync, utimesSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import path from 'node:path'

import { sessionFile } from './desktop-pool.ts'
import { rfbInput } from './rtc-input.ts'

import type { Peer } from './rtc-host.ts'
import type { SocketEvent, SocketLike } from './tunnel-client.ts'
import type { Duplex } from 'node:stream'

type Listener = (event: SocketEvent) => void

/** The computer-use proxy forgets a human owner 30 s after the last renewal. */
const CONTROL_RENEW_MS = 20_000
/** Well inside a Mac screen's idle grace (mac-screen.ts); on Linux it keeps a watched record among the newest. */
const WATCHING_MS = 60_000

/** The viewer's RFB messages that act on the picture: KeyEvent, PointerEvent and SetDesktopSize. */
const PICTURE_INPUT = new Set([4, 5, 251])

/** While bytes flow, the session record is confirmed at most this often; a stream still ends within it. */
const HELD_CHECK_MS = 100

/**
 * One viewer of the computer's desktop, through one session using it, multiplexed
 * on the device tunnel like the other streams. The first frame names the session,
 * the display and the viewer, and the display is connected only while that session
 * uses the desktop (its record, desktop-session.mjs and mac-screen.ts). Frames confirm that
 * record at most once per HELD_CHECK_MS; a control write reads it first.
 * From then on frames are RFB bytes, in base64 from the viewer: the viewer is the
 * owner and may always type. A control frame from the viewer hands the desktop
 * to them or back to the agents: while a human holds it, its computer-use
 * proxy refuses input tools. The stream closing hands it back.
 * Two viewers of one desktop share its control, last writer wins.
 * Where `rtc` makes a peer, the viewer may instead take the screen as H.264 over WebRTC: the
 * signals ride this stream as `{"t":"rtc",…}` and `{"rtc":…}` JSON, and the peer reads the
 * screen on a connection of its own. A viewer that never asks gets RFB bytes as before.
 */
export class VncStream implements SocketLike {
  readyState = 0
  private readonly listeners = new Map<string, Set<Listener>>()
  private socket: Duplex | undefined
  /** The display's control file, once the display is known. */
  private control = ''
  private viewer = ''
  private renew: ReturnType<typeof setInterval> | undefined
  private watching: ReturnType<typeof setInterval> | undefined
  /** The session stopped using the desktop. */
  private lost = false
  /** When the record was last confirmed, for the frame interval; starts before any time. */
  private checkedAt = Number.NEGATIVE_INFINITY
  private held = () => false
  private readonly pool: string
  /**
   * The display's RFB connection: a socket its Xvnc or a Mac's screen host listens on, or on
   * Windows the app's own screen, which is served in this process (windows-screen.ts).
   */
  private readonly connectScreen: (display: number) => Duplex

  /** Told when the viewer takes the desktop over or hands it back. */
  private readonly handedOver?: (human: boolean) => void
  /** Where set, the only viewer admitted: a Mac's screen opens for its own account alone. */
  private readonly owner?: () => string | null
  /** Where set, the WebRTC peer for a viewer who asks. */
  private readonly rtc?: () => Peer
  private peer: Peer | undefined
  private display = 0
  /** The peer's own connection to the screen. */
  private screen: Duplex | undefined
  /** The connection the viewer's picture comes from: `socket`, or `screen` once WebRTC connects. */
  private picture: Duplex | undefined
  /** The viewer's last window fit (SetDesktopSize). */
  private fit: Buffer | undefined

  constructor(
    pool: string,
    connectScreen: (display: number) => Duplex = (display) =>
      connect(path.join(pool, `${String(display)}.xdg`, 'vnc')),
    handedOver?: (human: boolean) => void,
    owner?: () => string | null,
    rtc?: () => Peer,
  ) {
    this.pool = pool
    this.connectScreen = connectScreen
    this.handedOver = handedOver
    this.owner = owner
    this.rtc = rtc
    queueMicrotask(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      this.emit('open', {})
    })
  }

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? new Set<Listener>()

    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  send(data: string): void {
    if (this.readyState !== 1) return
    if (!data.startsWith('{')) {
      // Frames confirm the session still uses the desktop at most once per HELD_CHECK_MS, not only on timers.
      if (!this.socket || !this.stillHeld()) return
      const bytes = Buffer.from(data, 'base64')

      // A window fit and the input that points into it go to the connection the picture comes from:
      // a Mac's screen host fits a window for its own connection alone.
      if (bytes[0] === 251) this.fit = bytes
      const to = PICTURE_INPUT.has(bytes[0]) ? this.picture : this.socket

      to?.write(bytes)

      return
    }
    try {
      const frame = JSON.parse(data) as {
        t?: string
        sessionId?: string
        display?: number
        viewer?: string
        owner?: string
        rtc?: { kind?: string; iceServers?: unknown }
      }
      const { display, sessionId } = frame

      if (frame.t === 'open' && !this.socket && sessionId && typeof display === 'number')
        this.open(sessionId, display, frame.viewer ?? '')
      else if (frame.t === 'control' && this.control) this.handOver(frame.owner === 'human')
      else if (frame.t === 'rtc' && frame.rtc && this.socket && this.stillHeld())
        this.signal(frame.rtc)
      else throw new Error('Invalid desktop frame')
    } catch {
      this.close()
    }
  }

  private open(sessionId: string, display: number, viewer: string): void {
    const record = sessionFile(this.pool, sessionId)

    if (!existsSync(record)) throw new Error('Not this agent’s desktop')
    if (this.owner && viewer !== this.owner()) throw new Error('Not this computer’s owner')
    this.display = display
    this.viewer = viewer.replace(/[^\w-]/gu, '')
    this.control = path.join(this.pool, `${String(display)}.xdg`, 'instabox-control')
    this.held = () => existsSync(record)
    // Someone is watching: the record stays among the newest kept.
    const touch = () => {
      if (!this.confirmHeld()) return
      try {
        utimesSync(record, new Date(), new Date())
      } catch {
        // The desktop is gone; the stream ends with its socket.
      }
    }

    touch()
    this.watching = setInterval(touch, WATCHING_MS)
    const socket = this.connectScreen(display)

    this.socket = socket
    this.picture = socket
    socket.on('data', (chunk: Buffer) => {
      if (this.stillHeld()) this.emit('message', { data: chunk })
    })
    socket.on('close', () => this.close())
    socket.on('error', () => this.close())
  }

  /** Starts, feeds or ends the WebRTC peer; without a `rtc` here the viewer keeps the RFB bytes. */
  private signal(rtc: { kind?: string; iceServers?: unknown }): void {
    if (!this.rtc) return
    if (rtc.kind === 'bye') return this.stopPeer()
    if (rtc.kind === 'config' && !this.peer) {
      const peer = this.rtc()
      const screen = this.connectScreen(this.display)

      this.peer = peer
      this.screen = screen
      screen.on('close', () => this.stopPeer())
      screen.on('error', () => this.stopPeer())
      peer.start(
        rtc.iceServers,
        screen,
        (data) => {
          if (this.peer === peer) this.fromPage(data)
        },
        () => {
          if (this.peer === peer) this.show(screen)
        },
      )
    } else this.peer?.signal(rtc)
  }

  /** The picture now comes from `picture`: the window a viewer in control has fitted is fitted there too. */
  private show(picture: Duplex | undefined): void {
    if (this.picture === picture) return
    this.picture = picture
    if (this.fit && this.renew) picture?.write(this.fit)
  }

  /** A text from the peer: a signal for the viewer, or the viewer's input, taken only while they hold control. */
  private fromPage(data: string): void {
    if (!data.startsWith('{"input":')) return this.emit('message', { data })
    const input =
      this.renew && this.stillHeld()
        ? rfbInput((JSON.parse(data) as { input: string }).input)
        : undefined

    if (input) this.screen?.write(input)
  }

  /** Ends the peer and says so: a viewer still here goes back to the RFB bytes at once, not after ICE gives up. */
  private stopPeer(): void {
    if (this.peer && this.readyState !== 3) {
      this.emit('message', { data: '{"rtc":{"kind":"bye"}}' })
      this.show(this.socket)
    }
    this.peer?.end()
    this.peer = undefined
    this.screen?.destroy()
    this.screen = undefined
  }

  /** The lock the proxy reads: a human owner must be renewed; the agent needs no entry. */
  private handOver(toHuman: boolean): void {
    this.handedOver?.(toHuman)
    clearInterval(this.renew)
    this.renew = undefined
    const write = () => {
      if (!this.confirmHeld()) return
      try {
        writeFileSync(
          this.control,
          toHuman ? `human ${this.viewer} ${String(Math.floor(Date.now() / 1000))}\n` : 'agent\n',
        )
      } catch {
        // The desktop is gone; the stream ends with its socket.
      }
    }

    write()
    if (toHuman) this.renew = setInterval(write, CONTROL_RENEW_MS)
  }

  /**
   * False, and the stream ended, once the session stopped using the desktop. Frames confirm the
   * record at most once per HELD_CHECK_MS, so a burst of them does not stat it again.
   */
  private stillHeld(): boolean {
    if (this.lost) return false
    const now = Date.now()

    // A clock that stepped backwards must not keep an old confirmation alive; check now.
    if (now >= this.checkedAt && now - this.checkedAt < HELD_CHECK_MS) return true

    return this.confirmHeld()
  }

  /** Reads the record now. Control and record writes must not be decided by the frame interval. */
  private confirmHeld(): boolean {
    if (this.lost) return false
    if (!this.held()) {
      this.lost = true
      this.close()

      return false
    }
    this.checkedAt = Date.now()

    return true
  }

  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    // Hands back only through a session still using the desktop.
    if (this.renew && !this.lost) this.handOver(false)
    clearInterval(this.renew)
    clearInterval(this.watching)
    this.stopPeer()
    this.socket?.destroy()
    this.emit('close', { code: 1000 })
    this.listeners.clear()
  }

  private emit(type: string, event: SocketEvent): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}
