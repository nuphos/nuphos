// The viewer's half of this computer's own screen on Windows (#5321), for the end-to-end run that
// drives it on a real Windows desktop (windows-screen-e2e.ts): RFB 3.8 to the screen's duplex, its
// ZRLE decoded back into a picture, and a viewer's pointer and keys sent the way a phone sends them.
import { constants as zlib, createInflate } from 'node:zlib'

import { nativeImage } from 'electron'

import type { WindowsScreen } from '../electron/main/local-runtime/windows-screen.ts'

const TILE = 64
const be16 = (value: number) => [(value >> 8) & 0xff, value & 0xff]
const be32 = (value: number) => [
  (value >>> 24) & 0xff,
  (value >> 16) & 0xff,
  (value >> 8) & 0xff,
  value & 0xff,
]
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export class Viewer {
  private readonly screen: WindowsScreen
  private bytes = Buffer.alloc(0)
  private readonly inflate = createInflate()
  private inflated: Buffer[] = []
  /** The framebuffer the updates paint, BGRA with every pixel opaque, as a picture needs. */
  private pixels = Buffer.alloc(0)
  width = 0
  height = 0
  name = ''

  constructor(screen: WindowsScreen) {
    this.screen = screen
    screen.on('data', (chunk: Buffer) => {
      this.bytes = Buffer.concat([this.bytes, chunk])
    })
    this.inflate.on('data', (chunk: Buffer) => this.inflated.push(chunk))
  }

  /** The handshake, which ends with the size and name the screen reports. */
  async open(): Promise<void> {
    const banner = (await this.read(12)).toString()

    if (banner !== 'RFB 003.008\n') throw new Error(`version ${JSON.stringify(banner)}`)
    this.screen.write(Buffer.from('RFB 003.008\n'))
    const security = await this.read(2)

    if (security[0] !== 1 || security[1] !== 1) throw new Error(`security ${[...security].join()}`)
    this.screen.write(Buffer.from([1]))
    if ((await this.read(4)).readUInt32BE(0) !== 0) throw new Error('security refused')
    // ClientInit, which the screen answers only once it has captured this computer.
    this.screen.write(Buffer.from([1]))
    const init = await this.read(24)

    this.resize(init.readUInt16BE(0), init.readUInt16BE(2))
    this.name = (await this.read(init.readUInt32BE(20))).toString()
  }

  /** Asks for the whole screen and paints the answer, as a viewer that just arrived does. */
  async frame(): Promise<Buffer> {
    this.screen.write(
      Buffer.from([3, 0, ...be16(0), ...be16(0), ...be16(this.width), ...be16(this.height)]),
    )
    const header = await this.read(4)

    if (header[0] !== 0) throw new Error(`message type ${String(header[0])}`)
    for (let rect = 0; rect < header.readUInt16BE(2); rect++) await this.rectangle()
    const png = nativeImage
      .createFromBitmap(this.pixels, { width: this.width, height: this.height })
      .toPNG()

    if (png.length === 0) throw new Error('the frame made no picture')

    return png
  }

  /** How many distinct colours the frame holds: a blank or black one holds a single colour. */
  colours(): number {
    const seen = new Set<number>()

    for (let at = 0; at + 4 <= this.pixels.length; at += 4 * 997)
      seen.add(this.pixels.readUInt32LE(at))

    return seen.size
  }

  pointer(mask: number, x: number, y: number): void {
    this.screen.write(Buffer.from([5, mask, ...be16(x), ...be16(y)]))
  }

  /** A key as a viewer sends it: pressed, then released. */
  key(keysym: number): void {
    for (const down of [1, 0]) this.screen.write(Buffer.from([4, down, 0, 0, ...be32(keysym)]))
  }

  type(text: string): void {
    for (const character of text) this.key(character.charCodeAt(0))
  }

  /** One rectangle: a new size, or ZRLE tiles of raw or solid colour (rfb-encode.ts). */
  private async rectangle(): Promise<void> {
    const header = await this.read(12)
    const x = header.readUInt16BE(0)
    const y = header.readUInt16BE(2)
    const width = header.readUInt16BE(4)
    const height = header.readUInt16BE(6)
    const encoding = header.readInt32BE(8)

    if (encoding === -223) return this.resize(width, height)
    if (encoding !== 16) throw new Error(`encoding ${String(encoding)}`)
    const tiles = await this.tiles(await this.read((await this.read(4)).readUInt32BE(0)))
    let at = 0

    for (let ty = y; ty < y + height; ty += TILE)
      for (let tx = x; tx < x + width; tx += TILE)
        at += this.tile(
          tiles,
          at,
          { x: tx, y: ty },
          {
            width: Math.min(TILE, x + width - tx),
            height: Math.min(TILE, y + height - ty),
          },
        )
    if (at !== tiles.length) throw new Error(`${String(tiles.length - at)} bytes left over`)
  }

  /** One tile into the framebuffer, and how many bytes of `tiles` it was. */
  private tile(
    tiles: Buffer,
    at: number,
    corner: { x: number; y: number },
    size: { width: number; height: number },
  ): number {
    const solid = tiles[at]

    if (solid !== 0 && solid !== 1) throw new Error(`subencoding ${String(solid)}`)
    for (let row = 0; row < size.height; row++)
      for (let column = 0; column < size.width; column++) {
        const from = at + 1 + (solid ? 0 : (row * size.width + column) * 3)
        const to = ((corner.y + row) * this.width + corner.x + column) * 4

        tiles.copy(this.pixels, to, from, from + 3)
        this.pixels[to + 3] = 0xff
      }

    return 1 + (solid ? 3 : size.width * size.height * 3)
  }

  /** The screen keeps one zlib stream for the whole connection, flushed once per rectangle. */
  private async tiles(chunk: Buffer): Promise<Buffer> {
    this.inflated = []
    this.inflate.write(chunk)
    await new Promise<void>((resolve) => this.inflate.flush(zlib.Z_SYNC_FLUSH, () => resolve()))

    return Buffer.concat(this.inflated)
  }

  private resize(width: number, height: number): void {
    this.width = width
    this.height = height
    this.pixels = Buffer.alloc(width * height * 4)
  }

  private async read(length: number): Promise<Buffer> {
    const until = Date.now() + 60_000

    while (this.bytes.length < length) {
      if (Date.now() > until) throw new Error(`${String(length)} bytes never arrived`)
      await wait(50)
    }
    const head = this.bytes.subarray(0, length)

    this.bytes = this.bytes.subarray(length)

    return head
  }
}
