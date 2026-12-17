import type { Duplex } from 'node:stream'

export type RfbScreen = {
  /** The screen has this size now; every pixel is yet to be drawn. */
  resize: (width: number, height: number) => Promise<void> | void
  /** RGBA pixels of one changed area; the screen is asked for more once what this returns is settled. */
  rect: (x: number, y: number, width: number, height: number, rgba: Buffer) => Promise<void> | void
  /**
   * Where set, the server may send the whole picture as H.264 (a Mac's screen host does, always):
   * Annex B data, and `flags` bit 0 says a new stream starts. Settles once it is drawn.
   */
  h264?: (flags: number, data: Buffer) => Promise<void> | void
}

/** No screen, and no name of one, is larger than this; a server claiming so is not one. */
const MAX_SIDE = 8192
const MAX_NAME = 1024
/** One frame of a screen's picture; a server sending more is not one. */
const MAX_H264 = 16 << 20

const RAW = 0
const H264 = 50
const DESKTOP_SIZE = -223
/** SetPixelFormat for pixels as bytes R, G, B, X: 32 bits, 8 per colour at shifts 0, 8 and 16. */
const PIXEL_FORMAT = Buffer.from([
  0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0,
])

/**
 * A viewer of an RFB screen that needs no authentication, such as a computer's own Xvnc socket,
 * asking for Raw pixels only: the socket stays on this computer, so nothing is worth compressing.
 */
export class RfbClient {
  private buffer = Buffer.alloc(0)
  /** Chunks received since the last parse, and how many bytes the parse is waiting for. */
  private chunks: Buffer[] = []
  private held = 0
  private want = 0
  private state: 'version' | 'security' | 'result' | 'init' | 'messages' = 'version'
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
        const list = this.screen.h264 ? [RAW, DESKTOP_SIZE, H264] : [RAW, DESKTOP_SIZE]
        const encodings = Buffer.alloc(4 + list.length * 4)

        encodings.writeUInt8(2, 0)
        encodings.writeUInt16BE(list.length, 2)
        list.forEach((encoding, at) => encodings.writeInt32BE(encoding, 4 + at * 4))
        this.socket.write(Buffer.concat([PIXEL_FORMAT, encodings]))
        this.state = 'messages'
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
      if (encoding === DESKTOP_SIZE) size = [width, height]
      else if (encoding === RAW) {
        if (width > MAX_SIDE || height > MAX_SIDE) throw new Error('Rectangle too large')
        const end = at + width * height * 4

        if (this.buffer.length < end) return this.short(end)
        const rgba = Buffer.from(this.buffer.subarray(at, end))

        for (let p = 3; p < rgba.length; p += 4) rgba[p] = 255
        rects.push(() => this.screen.rect(x, y, width, height, rgba))
        at = end
      } else if (encoding === H264 && this.screen.h264) {
        if (this.buffer.length < at + 8) return this.short(at + 8)
        const length = this.buffer.readUInt32BE(at)
        const end = at + 8 + length

        if (length > MAX_H264) throw new Error('Frame too large')
        if (this.buffer.length < end) return this.short(end)
        const flags = this.buffer.readUInt32BE(at + 4)
        const data = Buffer.from(this.buffer.subarray(at + 8, end))
        const draw = this.screen.h264.bind(this.screen)

        rects.push(() => draw(flags, data))
        at = end
      } else throw new Error('Unexpected encoding')
    }
    this.take(at)
    if (size) {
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
}
