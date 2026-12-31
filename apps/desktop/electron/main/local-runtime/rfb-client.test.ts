import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { RfbClient } from './rfb-client.ts'

import type { Duplex } from 'node:stream'

const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

/** A socket whose reads the test feeds and whose writes it collects. */
function socket() {
  const writes: Buffer[] = []
  const incoming = new PassThrough()
  const duplex = Object.assign(incoming, {
    write: (chunk: Buffer | string) => {
      writes.push(Buffer.from(chunk))

      return true
    },
  }) as unknown as Duplex

  return { duplex, writes, feed: (bytes: Buffer | number[]) => incoming.push(Buffer.from(bytes)) }
}

const init = (width: number, height: number) => {
  const bytes = Buffer.alloc(24)

  bytes.writeUInt16BE(width, 0)
  bytes.writeUInt16BE(height, 2)

  return bytes
}
const update = (pixels: number) =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 0, pixels, 0, 1, 0, 0, 0, 0]),
    Buffer.alloc(pixels * 4),
  ])
/** Every write that asks for a framebuffer update. */
const requests = (writes: Buffer[]) => writes.filter((w) => w.length === 10 && w[0] === 3)

async function handshake(feed: (bytes: Buffer | number[]) => void, width = 2, height = 1) {
  feed(Buffer.from('RFB 003.008\n'))
  await tick()
  feed([1, 1])
  await tick()
  feed([0, 0, 0, 0])
  await tick()
  feed(init(width, height))
  await tick()
}

test('the next update is asked for only once the last one is drawn', async () => {
  const { duplex, writes, feed } = socket()
  const painted: (() => void)[] = []

  RfbClient.watch(duplex, {
    resize: () => {},
    rect: () => new Promise<void>((resolve) => painted.push(resolve)),
  })
  await handshake(feed)
  assert.equal(requests(writes).length, 1)
  feed(update(2))
  await tick()
  assert.equal(painted.length, 1)
  assert.equal(requests(writes).length, 1)
  painted[0]?.()
  await tick()
  assert.equal(requests(writes).length, 2)
  assert.equal(requests(writes)[1]?.[1], 1)
})

test('an update that comes in many chunks is drawn once, whole', async () => {
  const { duplex, feed } = socket()
  const rects: number[] = []

  RfbClient.watch(duplex, { resize: () => {}, rect: (_x, _y, w, h) => void rects.push(w * h) })
  await handshake(feed, 8, 1)
  const bytes = update(8)

  for (let at = 0; at < bytes.length; at += 5) feed(bytes.subarray(at, at + 5))
  await tick()
  assert.deepEqual(rects, [8])
})

test('a screen or name larger than any real one ends the connection', async () => {
  for (const bytes of [
    init(9000, 1),
    Buffer.concat([init(2, 1).subarray(0, 20), Buffer.from([0, 1, 0, 0])]),
  ]) {
    const { duplex, feed } = socket()
    let destroyed = false

    duplex.destroy = () => {
      destroyed = true

      return duplex
    }
    RfbClient.watch(duplex, { resize: () => {}, rect: () => {} })
    feed(Buffer.from('RFB 003.008\n'))
    await tick()
    feed([1, 1])
    await tick()
    feed([0, 0, 0, 0])
    await tick()
    feed(bytes)
    await tick()
    assert.equal(destroyed, true)
  }
})

test('a screen that takes H.264 gets the host’s units, its bitrate level and a keyframe when asked', async () => {
  const { duplex, writes, feed } = socket()
  const units: Buffer[] = []
  const client = RfbClient.watch(duplex, {
    resize: () => {},
    h264: (unit) => void units.push(unit),
  })

  await handshake(feed, 4, 2)
  const encodings = (frame: Buffer | undefined) =>
    frame && Array.from({ length: frame.readUInt16BE(2) }, (_, i) => frame.readInt32BE(4 + i * 4))
  const asked = writes.filter((w) => w[0] === 2)

  assert.deepEqual(encodings(asked[0]), [50, -223])
  const unit = Buffer.from([0, 0, 0, 1, 0x65, 1, 2, 3])
  const header = Buffer.alloc(8)

  header.writeUInt32BE(unit.length, 0)
  feed(
    Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 0, 4, 0, 2, 0, 0, 0, 50]), header, unit]),
  )
  await tick()
  assert.deepEqual(units, [unit])
  assert.equal(requests(writes).at(-1)?.[1], 1)
  client.quality(6)
  client.quality(10)
  client.keyframe()
  assert.deepEqual(encodings(writes.filter((w) => w[0] === 2)[1]), [50, -223, -26])
  assert.equal(writes.filter((w) => w[0] === 2).length, 2)
  assert.deepEqual([...(requests(writes).at(-1) ?? [])], [3, 0, 0, 0, 0, 0, 0, 4, 0, 2])
})
