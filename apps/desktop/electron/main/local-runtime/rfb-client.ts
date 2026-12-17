import type { Duplex } from 'node:stream'

export type RfbScreen = {
  /** The screen has this size now; every pixel is yet to be drawn. */
  resize: (width: number, height: number) => void
  /** RGBA pixels of one changed area. */
  rect: (x: number, y: number, width: number, height: number, rgba: Buffer) => void
}

const RAW = 0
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
      this.buffer = Buffer.concat([this.buffer, chunk])
      try {
        while (this.step());
      } catch {
        socket.destroy()
      }
    })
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
        if (!this.take(12)) return false
        this.socket.write('RFB 003.008\n')
        this.state = 'security'

        return true
      case 'security': {
        if (this.buffer.length < 1) return false
        const count = this.buffer[0]

        if (this.buffer.length < 1 + count) return false
        if (!this.buffer.subarray(1, 1 + count).includes(1)) throw new Error('Needs a password')
        this.take(1 + count)
        this.socket.write(Buffer.from([1]))
        this.state = 'result'

        return true
      }
      case 'result': {
        const outcome = this.take(4)

        if (!outcome) return false
        if (outcome.readUInt32BE(0) !== 0) throw new Error('Refused')
        this.socket.write(Buffer.from([1]))
        this.state = 'init'

        return true
      }
      case 'init': {
        if (this.buffer.length < 24) return false
        const length = this.buffer.readUInt32BE(20)

        if (this.buffer.length < 24 + length) return false
        const width = this.buffer.readUInt16BE(0)
        const height = this.buffer.readUInt16BE(2)

        this.take(24 + length)
        const encodings = Buffer.alloc(12)

        encodings.writeUInt8(2, 0)
        encodings.writeUInt16BE(2, 2)
        encodings.writeInt32BE(RAW, 4)
        encodings.writeInt32BE(DESKTOP_SIZE, 8)
        this.socket.write(Buffer.concat([PIXEL_FORMAT, encodings]))
        this.state = 'messages'
        this.screen.resize(width, height)
        this.request(0, width, height)

        return true
      }
      case 'messages':
        return this.message()
    }
  }

  private message(): boolean {
    if (this.buffer.length < 1) return false
    const type = this.buffer[0]

    if (type === 2) return this.take(1) !== undefined
    if (type === 3) {
      if (this.buffer.length < 8) return false
      const length = this.buffer.readUInt32BE(4)

      return this.take(8 + length) !== undefined
    }
    if (type !== 0) throw new Error('Unsupported message')

    return this.update()
  }

  /** A framebuffer update, once all of it has come. */
  private update(): boolean {
    if (this.buffer.length < 4) return false
    const count = this.buffer.readUInt16BE(2)
    let at = 4
    const rects: (() => void)[] = []
    let size: [number, number] | undefined

    for (let i = 0; i < count; i++) {
      if (this.buffer.length < at + 12) return false
      const x = this.buffer.readUInt16BE(at)
      const y = this.buffer.readUInt16BE(at + 2)
      const width = this.buffer.readUInt16BE(at + 4)
      const height = this.buffer.readUInt16BE(at + 6)
      const encoding = this.buffer.readInt32BE(at + 8)

      at += 12
      if (encoding === DESKTOP_SIZE) size = [width, height]
      else if (encoding === RAW) {
        const end = at + width * height * 4

        if (this.buffer.length < end) return false
        const rgba = Buffer.from(this.buffer.subarray(at, end))

        for (let p = 3; p < rgba.length; p += 4) rgba[p] = 255
        rects.push(() => this.screen.rect(x, y, width, height, rgba))
        at = end
      } else throw new Error('Unexpected encoding')
    }
    this.take(at)
    if (size) {
      this.screen.resize(size[0], size[1])
      this.request(0, size[0], size[1])
    }
    for (const paint of rects) paint()
    // From here on only what changes.
    if (!size) this.request(1, 0xffff, 0xffff)

    return true
  }
}
