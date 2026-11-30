// This computer's own screen on Windows (#5321), handed over the way mac-screen.ts hands over a
// Mac's. There is no host to bundle there — TigerVNC ships no server for Windows and the bundle
// carries no native code of ours — so the app serves its own screen from the process it already
// runs in: Electron's desktopCapturer for the pixels, and the bundled Cua Driver, which Windows
// Computer Use already drives this computer with (#5269), for the viewer's pointer and keys.
// Nothing listens anywhere, so nothing else on the computer can reach the screen: the stream the
// tunnel serves is this duplex itself (vnc-stream.ts), and the lock, the owner check and the
// handover are the same ones a Mac's screen goes through.
//
// RFB 3.8 with security None and the ZRLE encoder a watched tab uses (rfb-encode.ts), on the same
// pull model: one update per request, holding everything that changed since the last one. A
// request on a still screen looks again until something moves, and a screen nobody watches is
// never captured.

import path from 'node:path'
import { Duplex } from 'node:stream'

import { CuaHost } from './cua-host.ts'
import { cuaDriverConfig } from './cua-stream.ts'
import { PageScreen, ZrleEncoder, be32, serverInitMessage, updateMessage } from './rfb-encode.ts'
import { BUTTONS, MODIFIERS, clientMessageLength, typed } from './rfb-input.ts'

import type { ServerConfig } from './cua-host.ts'
import type { Rect } from './rfb-encode.ts'
import type { NativeImage } from 'electron'

/** The long edge a viewer gets, in pixels: a phone's screen, and what ZRLE encodes in a frame's time. */
const MAX_SIDE = 1280
/** How soon a request still waiting on a change takes another look. */
const POLL_MS = 200
/** The pointer's own rate, so moving it cannot queue driver calls behind itself. */
const MOVE_MS = 100
/** A release this close to its press is a click; further off, the person dragged. */
const SLOP = 4
/** Wheel notches per RFB wheel press. */
const TICKS = 3
/** The label the driver sees. Every call is to the whole screen, never to one window. */
const SESSION = 'nuphos-screen'
/** A person at their own screen expects their keys and clicks where they are looking, so input is
 *  delivered as the system's own, not posted to a window's queue. */
const FOREGROUND = { delivery_mode: 'foreground' }
/** Nothing a viewer does needs the driver's approval, so nothing is ever granted. */
const DECLINE = () => Promise.resolve(false)
const NEVER = new AbortController().signal

/** The driver's names for the keys that type nothing. */
const KEYS: Record<number, string> = {
  0xff08: 'backspace',
  0xff09: 'tab',
  0xff0d: 'return',
  0xff1b: 'escape',
  0xff50: 'home',
  0xff51: 'left',
  0xff52: 'up',
  0xff53: 'right',
  0xff54: 'down',
  0xff55: 'pageup',
  0xff56: 'pagedown',
  0xff57: 'end',
  0xffff: 'delete',
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => [0xffbe + index, `f${String(index + 1)}`]),
  ),
}

/** The driver's names for the modifiers a viewer holds. */
const HELD = { shift: 'shift', control: 'ctrl', alt: 'alt', meta: 'win' } as const

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** One viewer of this computer's screen, as the duplex the desktop stream reads and writes. */
export class WindowsScreen extends Duplex {
  private readonly screen = new PageScreen()
  private readonly zrle = new ZrleEncoder()
  /** The bundled driver, or null where the bundle carries none. */
  private readonly driver: ServerConfig | null
  private host: CuaHost | undefined
  /** Bytes from the viewer not yet read as a message. */
  private received = Buffer.alloc(0)
  /** `ready`: ClientInit arrived, and ServerInit needs the first capture's size. */
  private phase: 'version' | 'security' | 'init' | 'ready' | 'messages' = 'version'
  private wantsUpdate = false
  private resized = false
  /** A capture loop is running; a second request must not start another. */
  private looking = false
  /** Screen pixels per captured pixel: a viewer's coordinates are the capture's. */
  private scale = 1
  private buttons = 0
  private press: { x: number; y: number } | undefined
  private lastMove = 0
  private readonly modifiers = new Set<string>()

  /** `driver` is the bundled Cua Driver, which is this screen's host on Windows (screenHost). */
  constructor(driver: string) {
    super()
    this.driver = cuaDriverConfig(path.dirname(driver), false, 'win32')
    this.push(Buffer.from('RFB 003.008\n'))
  }

  override _read(): void {
    // Everything is pushed as it is produced: a capture when asked for, input's answers never.
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.received = Buffer.concat([this.received, chunk])
    try {
      this.parse()
    } catch {
      this.destroy()
    }
    done()
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.zrle.close()
    void this.host?.close()
    done(error)
  }

  /** The viewer's messages, as far as the bytes that arrived go. */
  private parse(): void {
    for (;;) {
      if (this.phase === 'version') {
        if (this.received.length < 12) return
        this.head(12)
        this.push(Buffer.from([1, 1]))
        this.phase = 'security'
      } else if (this.phase === 'security') {
        if (this.received.length < 1) return
        if (this.head(1)[0] !== 1) throw new Error('security')
        this.push(Buffer.from(be32(0)))
        this.phase = 'init'
      } else if (this.phase === 'init') {
        if (this.received.length < 1) return
        this.head(1)
        this.phase = 'ready'
        // ServerInit carries the screen's size, which only a capture knows.
        this.look().then(
          () => this.serverInit(),
          () => this.destroy(),
        )

        return
      } else if (this.phase === 'ready' || !this.message()) return
    }
  }

  private serverInit(): void {
    if (this.destroyed) return
    this.phase = 'messages'
    this.push(serverInitMessage(this.screen, 'This computer'))
    try {
      this.parse()
    } catch {
      this.destroy()
    }
  }

  /** One viewer message, if all of it has arrived. */
  private message(): boolean {
    const bytes = this.received
    const length = clientMessageLength(bytes)

    if (length === null || bytes.length < length) return false
    const type = bytes.readUInt8(0)
    const message = this.head(length)

    if (type === 3) {
      // A full request redraws everything; an incremental one waits for a change.
      if (message[1] === 0) this.screen.invalidate()
      this.wantsUpdate = true
      void this.update()
    } else if (type === 4) this.key(message[1] === 1, message.readUInt32BE(4))
    else if (type === 5)
      this.pointer(message[1], message.readUInt16BE(2), message.readUInt16BE(4))

    return true
  }

  /** The next `length` bytes of what the viewer sent; Readable has its own `take`. */
  private head(length: number): Buffer {
    const head = this.received.subarray(0, length)

    this.received = this.received.subarray(length)

    return head
  }

  /** Sends one update as soon as the screen has changed; until then it keeps looking. */
  private async update(): Promise<void> {
    if (this.looking || this.phase !== 'messages') return
    this.looking = true
    try {
      while (this.wantsUpdate && !this.destroyed) {
        if (this.screen.changed || this.resized) {
          await this.send()

          return
        }
        await this.look()
        if (!this.screen.changed && !this.resized) await wait(POLL_MS)
      }
    } catch {
      this.destroy()
    } finally {
      this.looking = false
    }
  }

  private async send(): Promise<void> {
    const rect = this.screen.take()
    const resized = this.resized

    this.wantsUpdate = false
    this.resized = false
    const zrle = rect ? await this.zrle.encode(this.screen, rect) : null

    if (!this.destroyed) this.push(updateMessage(this.screen, rect, zrle, resized))
  }

  /** One capture: what changed goes into the screen, and a still screen leaves it alone. */
  private async look(): Promise<void> {
    const { desktopCapturer, screen } = await import('electron')
    const display = screen.getPrimaryDisplay()
    // Windows' own pixels, which are the driver's coordinates too (get_screen_size).
    const width = Math.round(display.size.width * display.scaleFactor)
    const height = Math.round(display.size.height * display.scaleFactor)
    const shrink = Math.min(1, MAX_SIDE / Math.max(width, height))
    const [source] = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(width * shrink), height: Math.round(height * shrink) },
    })
    const image = source?.thumbnail
    const size = image?.getSize()

    if (!image || !size?.width || !size.height)
      throw new Error('This computer’s screen could not be captured.')
    this.scale = width / size.width
    const dirty = this.difference(image, size)

    if (!dirty) return
    // The whole screen is painted from the capture itself; a part of it is cropped out first,
    // which is what PageScreen takes for an area smaller than its image.
    const part = dirty.height === size.height ? image : image.crop(dirty)

    if (this.screen.paint(part, dirty)) this.resized = this.phase === 'messages'
  }

  /**
   * The rows that changed since the last capture, or null when none did. The screen holds the
   * last one in the same BGRA layout, so the comparison copies nothing.
   */
  private difference(image: NativeImage, size: { width: number; height: number }): Rect | null {
    const whole = { x: 0, y: 0, ...size }

    if (this.screen.width !== size.width || this.screen.height !== size.height) return whole
    const bitmap = image.toBitmap()
    const stride = size.width * 4

    if (bitmap.length < stride * size.height) return whole
    let top = -1
    let bottom = 0

    for (let row = 0; row < size.height; row++) {
      const at = row * stride

      if (bitmap.compare(this.screen.pixels, at, at + stride, at, at + stride) === 0) continue
      if (top < 0) top = row
      bottom = row + 1
    }

    return top < 0 ? null : { x: 0, y: top, width: size.width, height: bottom - top }
  }

  /** One driver call on the whole screen. The driver starts at the first event and exits when idle. */
  private act(tool: string, args: Record<string, unknown>): void {
    const driver = this.driver

    if (!driver || this.destroyed) return
    this.host ??= new CuaHost(SESSION, driver, () => {
      this.host = undefined
    })
    void this.host
      .run(
        {
          session: SESSION,
          turn: SESSION,
          tool,
          arguments: { scope: 'desktop', session: SESSION, ...args },
        },
        NEVER,
        DECLINE,
      )
      // A refused or failed event is this viewer's to notice on screen; the next one still goes.
      .catch(() => {})
  }

  private pointer(mask: number, rawX: number, rawY: number): void {
    const x = Math.round(rawX * this.scale)
    const y = Math.round(rawY * this.scale)
    const changed = mask ^ this.buttons

    for (const [bit, button] of BUTTONS)
      if (changed & bit) {
        if (mask & bit) this.press = { x, y }
        else this.release(button, x, y)
      }
    // Wheel bits come as a press then a release; the press scrolls.
    const pressed = mask & ~this.buttons
    const direction =
      pressed & 8 ? 'up' : pressed & 16 ? 'down' : pressed & 32 ? 'left' : pressed & 64 ? 'right' : ''

    if (direction) this.act('scroll', { ...FOREGROUND, x, y, direction, amount: TICKS })
    this.buttons = mask
    // A pointer only being moved follows at its own rate; a held one moves with its drag.
    if (!mask && !changed && Date.now() - this.lastMove > MOVE_MS) {
      this.lastMove = Date.now()
      this.act('move_cursor', { x, y })
    }
  }

  /** A release near its press is a click; further off, the person dragged from there to here. */
  private release(button: string, x: number, y: number): void {
    const from = this.press

    this.press = undefined
    if (!from) return
    if (Math.abs(from.x - x) <= SLOP && Math.abs(from.y - y) <= SLOP)
      this.act('click', { ...FOREGROUND, x, y, button })
    else
      this.act('drag', {
        ...FOREGROUND,
        from_x: from.x,
        from_y: from.y,
        to_x: x,
        to_y: y,
        button,
      })
  }

  private key(down: boolean, keysym: number): void {
    const modifier = MODIFIERS[keysym]

    if (modifier) {
      if (down) this.modifiers.add(HELD[modifier])
      else this.modifiers.delete(HELD[modifier])

      return
    }
    // The driver presses and releases a key in one call, so only the press is sent on.
    if (!down) return
    const modifiers = [...this.modifiers]
    const named = KEYS[keysym]
    const char = typed(keysym)
    // A shortcut (⌃C, ⊞R) is a key press; plain text is typed, shift and all.
    const shortcut = modifiers.some((held) => held !== 'shift')

    if (named) this.act('press_key', { ...FOREGROUND, key: named, modifiers })
    else if (char && shortcut)
      this.act('press_key', { ...FOREGROUND, key: char.toLowerCase(), modifiers })
    else if (char) this.act('type_text', { ...FOREGROUND, text: char })
  }
}
