// A Mac's screen offered to one viewer over WebRTC (#7476). The bundle's rtc-host, a small Pion
// program (local-runtime/rtc-host), puts the screen host's own H.264 into RTP as it is, so the
// screen is encoded once, by VideoToolbox, and nothing draws it again on its way. This process
// keeps the RFB connection: it asks the screen host for H.264, hands each frame over, and asks for
// the next one when rtc-host says the link has room for it. Frames on stdin and stdout are a
// 4-byte big-endian length, a type byte and a payload; rtc-host's main.go lists the types.

import { spawn } from 'node:child_process'

import { RfbClient } from './rfb-client.ts'

import type { RfbScreen } from './rfb-client.ts'
import type { Peer } from './vnc-stream.ts'
import type { ChildProcessByStdio } from 'node:child_process'
import type { Duplex, Readable, Writable } from 'node:stream'

/** A frame from rtc-host larger than this is not one; its offer is the largest. */
const MAX_FRAME = 1 << 20

export class RtcHost implements Peer, RfbScreen {
  private child: ChildProcessByStdio<Writable, Readable, null> | undefined
  private client: RfbClient | undefined
  private screen: Duplex | undefined
  private buffer = Buffer.alloc(0)
  /** Settles once rtc-host wants the next frame. */
  private next: (() => void) | undefined
  private readonly binary: string

  constructor(binary: string) {
    this.binary = binary
  }

  start(iceServers: unknown, screen: Duplex, say: (text: string) => void): void {
    const child = spawn(this.binary, [], { stdio: ['pipe', 'pipe', 'inherit'] })

    this.child = child
    this.screen = screen
    // rtc-host ends when its viewer goes; so does its connection to the screen, and the stream lets go of it.
    child.on('error', () => this.end())
    child.on('exit', () => this.end())
    child.stdin.on('error', () => this.end())
    child.stdout.on('data', (chunk: Buffer) => this.read(chunk, say))
    this.write('c', Buffer.from(JSON.stringify(iceServers ?? [])))
    this.client = RfbClient.watch(screen, this)
  }

  signal(rtc: unknown): void {
    this.write('s', Buffer.from(JSON.stringify(rtc)))
  }

  resize(): void {
    // The viewer's video takes the new size from the keyframe that follows.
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

  private write(type: string, payload: Buffer): void {
    const head = Buffer.alloc(5)

    head.writeUInt32BE(1 + payload.length)
    head.write(type, 4, 'latin1')
    this.child?.stdin.write(Buffer.concat([head, payload]))
  }

  private read(chunk: Buffer, say: (text: string) => void): void {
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
      else if (type === 'q' && payload.length === 1) this.client?.quality(payload[0])
    }
  }
}
