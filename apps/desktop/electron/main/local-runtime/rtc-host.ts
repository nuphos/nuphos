// A computer's screen offered to one viewer over WebRTC (#7476). The bundle's rtc-host, a small
// Pion program (local-runtime/rtc-host), puts a Mac's screen host's own H.264 into RTP as it is, so
// that screen is encoded once, by VideoToolbox. A Linux computer's Xvnc sends pixels instead,
// which rtc-host encodes with Cisco's OpenH264 at the path it is given (#7662). This process
// keeps the RFB connection: it hands each frame or update over, and asks for the next one when
// rtc-host says the link has room for it. Frames on stdin and stdout are a 4-byte big-endian
// length, a type byte and a payload; rtc-host's main.go lists the types.

import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

import { RfbClient } from './rfb-client.ts'

import type { RfbScreen } from './rfb-client.ts'
import type { ChildProcessByStdio } from 'node:child_process'
import type { Duplex, Readable, Writable } from 'node:stream'

/** One viewer's WebRTC peer for the screen: `RtcHost`. */
export type Peer = {
  /**
   * Offers the screen read from its own RFB connection `screen` to a viewer who got `iceServers`.
   * What it has to say comes to `say` as JSON texts: `{"rtc":…}` for the viewer, `{"input":…}` from them.
   * `connected` is told, maybe more than once, that their picture now comes from `screen`.
   */
  start: (
    iceServers: unknown,
    screen: Duplex,
    say: (text: string) => void,
    connected: () => void,
  ) => void
  /** A signal from the viewer for the peer connection. */
  signal: (rtc: unknown) => void
  end: () => void
}

/** A frame from rtc-host larger than this is not one; its offer is the largest. */
const MAX_FRAME = 1 << 20
/** Pixels go to rtc-host in bands of rows no larger than this, well under what it takes in one frame. */
const MAX_BAND = 4 << 20

/**
 * Peers for a screen that sends pixels, a Linux desktop pool's: there once rtc-host has fetched
 * Cisco's OpenH264 into `dir` and checked it (#7662), and `ready` is told. Until then, or with
 * NUPHOS_OPENH264=off, there are none, and viewers keep the RFB bytes.
 */
export function pixelPeers(binary: string, dir: string, ready: () => void, env = process.env) {
  let library: string | undefined

  if (env.NUPHOS_OPENH264 !== 'off' && existsSync(binary))
    execFile(binary, ['openh264', dir], (error, stdout) => {
      if (error) return console.warn(`Remote desktops stay on the tunnel: ${error.message}`)
      library = stdout.trim()
      ready()
    })

  return (path = library) => (path ? () => new RtcHost(binary, [path]) : undefined)
}

export class RtcHost implements Peer, RfbScreen {
  private child: ChildProcessByStdio<Writable, Readable, null> | undefined
  private client: RfbClient | undefined
  private screen: Duplex | undefined
  private buffer = Buffer.alloc(0)
  /** Settles once rtc-host wants the next frame. */
  private next: (() => void) | undefined
  /** The update whose rectangles are being handed over; it ends once they all are. */
  private update: Promise<void> | undefined
  private readonly binary: string
  private readonly args: string[]

  /** `args` is OpenH264's path for a screen that sends pixels. */
  constructor(binary: string, args: string[] = []) {
    this.binary = binary
    this.args = args
  }

  start(
    iceServers: unknown,
    screen: Duplex,
    say: (text: string) => void,
    connected: () => void,
  ): void {
    const child = spawn(this.binary, this.args, { stdio: ['pipe', 'pipe', 'inherit'] })

    this.child = child
    this.screen = screen
    // rtc-host ends when its viewer goes; so does its connection to the screen, and the stream lets go of it.
    child.on('error', () => this.end())
    child.on('exit', () => this.end())
    child.stdin.on('error', () => this.end())
    child.stdout.on('data', (chunk: Buffer) => this.read(chunk, say, connected))
    this.write('c', Buffer.from(JSON.stringify(iceServers ?? [])))
    this.client = RfbClient.watch(screen, this)
  }

  signal(rtc: unknown): void {
    this.write('s', Buffer.from(JSON.stringify(rtc)))
  }

  /** The viewer's video takes the new size from the keyframe that follows. */
  resize(width: number, height: number): void {
    const size = Buffer.alloc(4)

    size.writeUInt16BE(width, 0)
    size.writeUInt16BE(height, 2)
    this.write('z', size)
  }

  /** One rectangle of an update; the update is encoded once all of its rectangles are in. */
  rect(x: number, y: number, width: number, height: number, rgba: Buffer): Promise<void> {
    const rows = Math.max(1, Math.floor(MAX_BAND / (width * 4)))

    for (let row = 0; row < height; row += rows) {
      const band = Math.min(rows, height - row)
      const head = Buffer.alloc(8)

      head.writeUInt16BE(x, 0)
      head.writeUInt16BE(y + row, 2)
      head.writeUInt16BE(width, 4)
      head.writeUInt16BE(band, 6)
      this.write('r', head, rgba.subarray(row * width * 4, (row + band) * width * 4))
    }
    this.update ??= new Promise((resolve) =>
      queueMicrotask(() => {
        this.update = undefined
        this.next = resolve
        this.write('e', Buffer.alloc(0))
      }),
    )

    return this.update
  }

  h264(unit: Buffer): Promise<void> {
    return new Promise((resolve) => {
      this.next = resolve
      this.write('v', unit)
    })
  }

  end(): void {
    const { child, screen } = this

    this.child = undefined
    this.screen = undefined
    child?.kill()
    screen?.destroy()
  }

  private write(type: string, ...payload: Buffer[]): void {
    const head = Buffer.alloc(5)

    head.writeUInt32BE(1 + payload.reduce((sum, part) => sum + part.length, 0))
    head.write(type, 4, 'latin1')
    this.child?.stdin.write(Buffer.concat([head, ...payload]))
  }

  private read(chunk: Buffer, say: (text: string) => void, connected: () => void): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 5) {
      const length = this.buffer.readUInt32BE(0)

      if (length < 1 || length > MAX_FRAME) return this.end()
      if (this.buffer.length < 4 + length) return
      const type = String.fromCharCode(this.buffer[4])
      const payload = this.buffer.subarray(5, 4 + length)

      this.buffer = this.buffer.subarray(4 + length)
      if (type === 't') say(payload.toString())
      else if (type === 'w') {
        const next = this.next

        this.next = undefined
        next?.()
      } else if (type === 'k') this.client?.keyframe()
      else if (type === 'q' && payload.length === 1) {
        this.client?.quality(payload[0])
        // rtc-host says its first quality level once the viewer connects (pacer.connect in main.go).
        connected()
      }
    }
  }
}
