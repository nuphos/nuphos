// This computer's own screen on Windows (#5321), handed over the way mac-screen.ts hands over a
// Mac's. There is no host to bundle there — TigerVNC ships no server for Windows and the bundle
// carries no native code of ours — so the app serves its own screen from the process it already
// runs in: Electron's desktopCapturer for the pixels, and the bundled Cua Driver, which Windows
// Computer Use already drives this computer with (#5269), for the viewer's pointer and keys
// (windows-input.ts).
// Nothing listens anywhere, so nothing else on the computer can reach the screen: the stream the
// tunnel serves is this duplex itself (vnc-stream.ts), and the lock, the owner check and the
// handover are the same ones a Mac's screen goes through.
//
// RFB 3.8 with security None and the ZRLE encoder a watched tab uses (rfb-encode.ts), on the same
// pull model: one update per request, holding everything that changed since the last one. A
// request on a still screen looks again until something moves, and a screen nobody watches is
// never captured.

import { Duplex } from 'node:stream'

import { PageScreen, ZrleEncoder, be32, serverInitMessage, updateMessage } from './rfb-encode.ts'
import { clientMessageLength } from './rfb-input.ts'
import { WindowsInput } from './windows-input.ts'

import type { Rect } from './rfb-encode.ts'
import type { NativeImage } from 'electron'

/** The long edge a viewer gets, in pixels: a phone's screen, and what ZRLE encodes in a frame's time. */
const MAX_SIDE = 1280
/** How soon a request still waiting on a change takes another look. */
const POLL_MS = 200
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** One viewer of this computer's screen, as the duplex the desktop stream reads and writes. */
export class WindowsScreen extends Duplex {
  private readonly screen = new PageScreen()
  private readonly zrle = new ZrleEncoder()
  /** What the viewer does to this computer, in the screen's own pixels (windows-input.ts). */
  private readonly input: WindowsInput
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

  /** `driver` is the bundled Cua Driver, which is this screen's host on Windows (screenHost). */
  constructor(driver: string) {
    super()
    this.input = new WindowsInput(driver)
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
    this.input.close()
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
    } else if (type === 4) this.input.key(message[1] === 1, message.readUInt32BE(4))
    else if (type === 5)
      // A viewer aims at the capture; the computer is reached in its own pixels.
      this.input.pointer(
        message[1],
        Math.round(message.readUInt16BE(2) * this.scale),
        Math.round(message.readUInt16BE(4) * this.scale),
      )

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
        // Looking first is what makes the answer this computer as it is now: a request that asks
        // for the whole screen has everything to send before anything has been captured for it.
        await this.look()
        if (this.screen.changed || this.resized) {
          await this.send()

          return
        }
        await wait(POLL_MS)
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
}
