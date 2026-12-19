import type { Duplex } from 'node:stream'

export type RfbScreen = {
  /** The screen has this size now; every pixel is yet to be drawn. */
  resize: (width: number, height: number) => Promise<void> | void
  /** RGBA pixels of one changed area; the screen is asked for more once what this returns is settled. */
  rect?: (x: number, y: number, width: number, height: number, rgba: Buffer) => Promise<void> | void
  /**
   * Where set, the screen is asked for H.264 (Open H.264, which a Mac's screen host sends): one
   * access unit in Annex B, and the next is asked for once what this returns is settled. A screen
   * that has no H.264, such as Xvnc, sends Raw pixels to `rect` all the same.
   */
  h264?: (unit: Buffer) => Promise<void> | void
}

/** No screen, and no name of one, is larger than this; a server claiming so is not one. */
const MAX_SIDE = 8192
const MAX_NAME = 1024

const RAW = 0
const OPEN_H264 = 50
const DESKTOP_SIZE = -223
/** QualityLevel 0 to 9 (RFB pseudo-encodings -32 to -23): what a Mac's screen host sets its bitrate by. */
const QUALITY_0 = -32
/** A frame's units, however large the screen; a host claiming more is not one. */
const MAX_UNIT = 16 << 20
/** SetPixelFormat for pixels as bytes R, G, B, X: 32 bits, 8 per colour at shifts 0, 8 and 16. */
const PIXEL_FORMAT = Buffer.from([
  0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0,
])

/**
 * A viewer of an RFB screen that needs no authentication, such as a computer's own Xvnc socket,
 * asking for Raw pixels: the socket stays on this computer, so nothing is worth compressing. A
 * screen that takes H.264 gets a Mac's screen host's own frames instead, encoded once there.
 */
export class RfbClient {
  private buffer = Buffer.alloc(0)
  /** Chunks received since the last parse, and how many bytes the parse is waiting for. */
  private chunks: Buffer[] = []
  private held = 0
  private want = 0
  private state: 'version' | 'security' | 'result' | 'init' | 'messages' = 'version'
  private width = 0
  private height = 0
  private readonly socket: Duplex
  private readonly screen: RfbScreen

  static watch(socket: Duplex, screen: RfbScreen): RfbClient {
    return new RfbClient(socket, screen)
  }

  private constructor(socket: Duplex, screen: RfbScreen) {
    this.socket = socket
    this.screen = screen
    socket.on('data', (chunk: Buffer) => {
      this.chunks.push(chunk)
      this.held += chunk.length
      // A large update comes in many chunks: join them once, when all of it is here.
      if (this.buffer.length + this.held < this.want) return
      this.buffer = Buffer.concat([this.buffer, ...this.chunks])
      this.chunks = []
      this.held = 0
      try {
        while (this.step());
      } catch {
        socket.destroy()
      }
    })
  }

  /** Not enough bytes yet: nothing is parsed again until `length` of them are here. */
  private short(length: number): false {
    this.want = length

    return false
  }

  private take(length: number): Buffer | undefined {
    if (this.buffer.length < length) return undefined
    const head = this.buffer.subarray(0, length)

    this.buffer = this.buffer.subarray(length)

    return head
  }

  /** The next frame starts the picture again: the viewer lost some of it. */
  keyframe(): void {
    if (this.state === 'messages') this.request(0, this.width, this.height)
  }

  /** The H.264 bitrate the link has room for, as an RFB quality level from 0 to 9. */
  quality(level: number): void {
    if (this.state === 'messages' && this.screen.h264 && level >= 0 && level <= 9)
      this.encodings(QUALITY_0 + level)
  }

  private encodings(...extra: number[]): void {
    const list = [this.screen.h264 ? OPEN_H264 : RAW, DESKTOP_SIZE, ...extra]
    const frame = Buffer.alloc(4 + list.length * 4)

    frame.writeUInt8(2, 0)
    frame.writeUInt16BE(list.length, 2)
    list.forEach((encoding, i) => frame.writeInt32BE(encoding, 4 + i * 4))
    this.socket.write(frame)
  }

  private request(incremental: number, width: number, height: number): void {
    const frame = Buffer.alloc(10)

    frame.writeUInt8(3, 0)
    frame.writeUInt8(incremental, 1)
    frame.writeUInt16BE(width, 6)
    frame.writeUInt16BE(height, 8)
    this.socket.write(frame)
  }

  private step(): boolean {
    switch (this.state) {
      case 'version':
        if (!this.take(12)) return this.short(12)
        this.socket.write('RFB 003.008\n')
        this.state = 'security'

        return true
      case 'security': {
        if (this.buffer.length < 1) return this.short(1)
        const count = this.buffer[0]

        if (this.buffer.length < 1 + count) return this.short(1 + count)
        if (!this.buffer.subarray(1, 1 + count).includes(1)) throw new Error('Needs a password')
        this.take(1 + count)
        this.socket.write(Buffer.from([1]))
        this.state = 'result'

        return true
      }
      case 'result': {
        const outcome = this.take(4)

        if (!outcome) return this.short(4)
        if (outcome.readUInt32BE(0) !== 0) throw new Error('Refused')
        this.socket.write(Buffer.from([1]))
        this.state = 'init'

        return true
      }
      case 'init': {
        if (this.buffer.length < 24) return this.short(24)
        const length = this.buffer.readUInt32BE(20)

        if (length > MAX_NAME) throw new Error('Name too long')
        if (this.buffer.length < 24 + length) return this.short(24 + length)
        const width = this.buffer.readUInt16BE(0)
        const height = this.buffer.readUInt16BE(2)

        if (width > MAX_SIDE || height > MAX_SIDE) throw new Error('Screen too large')

        this.take(24 + length)
        this.socket.write(PIXEL_FORMAT)
        this.encodings()
        this.state = 'messages'
        this.width = width
        this.height = height
        void this.screen.resize(width, height)
        this.request(0, width, height)

        return true
      }
      case 'messages':
        return this.message()
    }
  }

  private message(): boolean {
    if (this.buffer.length < 1) return this.short(1)
    const type = this.buffer[0]

    if (type === 2) return this.take(1) !== undefined
    if (type === 3) {
      if (this.buffer.length < 8) return this.short(8)
      const length = this.buffer.readUInt32BE(4)

      return this.take(8 + length) !== undefined || this.short(8 + length)
    }
    if (type !== 0) throw new Error('Unsupported message')

    return this.update()
  }

  /** A framebuffer update, once all of it has come. */
  private update(): boolean {
    if (this.buffer.length < 4) return this.short(4)
    const count = this.buffer.readUInt16BE(2)
    let at = 4
    const rects: (() => Promise<void> | void)[] = []
    let size: [number, number] | undefined

    for (let i = 0; i < count; i++) {
      if (this.buffer.length < at + 12) return this.short(at + 12)
      const x = this.buffer.readUInt16BE(at)
      const y = this.buffer.readUInt16BE(at + 2)
      const width = this.buffer.readUInt16BE(at + 4)
      const height = this.buffer.readUInt16BE(at + 6)
      const encoding = this.buffer.readInt32BE(at + 8)

      at += 12
      if (encoding === DESKTOP_SIZE) {
        size = [width, height]
        continue
      }
      const [end, paint] = this.rect(at, x, y, width, height, encoding)

      if (!paint) return this.short(end)
      rects.push(paint)
      at = end
    }
    this.take(at)
    if (size) {
      this.width = size[0]
      this.height = size[1]
      void this.screen.resize(size[0], size[1])
      this.request(0, size[0], size[1])
    }
    // Only what changes from here on, and only once this update is drawn: a screen that
    // keeps changing must not queue its pixels faster than the page takes them.
    void Promise.all(rects.map((paint) => Promise.resolve(paint()))).then(() => {
      if (!size && !this.socket.destroyed) this.request(1, 0xffff, 0xffff)
    })

    return true
  }

  /** The body of one rectangle at `at`: where it ends and what draws it, or only where it ends while it has not all come. */
  private rect(
    at: number,
    x: number,
    y: number,
    width: number,
    height: number,
    encoding: number,
  ): [number, (() => Promise<void> | void)?] {
    if (encoding === RAW) {
      if (width > MAX_SIDE || height > MAX_SIDE) throw new Error('Rectangle too large')
      const end = at + width * height * 4

      if (this.buffer.length < end) return [end]
      const rgba = Buffer.from(this.buffer.subarray(at, end))

      for (let p = 3; p < rgba.length; p += 4) rgba[p] = 255

      return [end, () => this.screen.rect?.(x, y, width, height, rgba)]
    }
    if (encoding !== OPEN_H264 || !this.screen.h264) throw new Error('Unexpected encoding')
    // A length, flags that only say the picture starts again, which its keyframe does anyway, and the units.
    if (this.buffer.length < at + 8) return [at + 8]
    const length = this.buffer.readUInt32BE(at)

    if (length > MAX_UNIT) throw new Error('Frame too large')
    const end = at + 8 + length

    if (this.buffer.length < end) return [end]
    const unit = Buffer.from(this.buffer.subarray(at + 8, end))

    return [end, () => this.screen.h264?.(unit)]
  }
}
