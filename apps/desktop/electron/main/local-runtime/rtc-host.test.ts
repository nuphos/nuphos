import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { RtcHost } from './rtc-host.ts'

import type { Duplex } from 'node:stream'

const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Stands in for rtc-host: it offers once it has the ICE servers, connects on the viewer's answer
 * (a bitrate level, a keyframe, then the viewer's click), and wants the next frame after each one.
 */
const FAKE = `#!/usr/bin/env node
let buffer = Buffer.alloc(0)
const send = (type, payload) => {
  const head = Buffer.alloc(5)
  head.writeUInt32BE(1 + payload.length)
  head.write(type, 4, 'latin1')
  process.stdout.write(Buffer.concat([head, payload]))
}
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
    const type = String.fromCharCode(buffer[4])
    const payload = buffer.subarray(5, 4 + buffer.readUInt32BE(0))
    buffer = buffer.subarray(4 + buffer.readUInt32BE(0))
    if (type === 'c') send('t', Buffer.from(JSON.stringify({ rtc: { kind: 'offer', servers: JSON.parse(payload) } })))
    if (type === 's') {
      send('q', Buffer.from([6]))
      send('k', Buffer.alloc(0))
      send('t', Buffer.from('{"input":{"k":"p","x":1,"y":1,"b":1}}'))
    }
    if (type === 'v') send('w', Buffer.alloc(0))
  }
})
`

/** An RFB socket the test feeds as a Mac's screen host, and every write made to it. */
function screen() {
  const writes: Buffer[] = []
  const incoming = new PassThrough()
  const duplex = Object.assign(incoming, {
    write: (chunk: Buffer | string) => {
      writes.push(Buffer.from(chunk))

      return true
    },
  }) as unknown as Duplex
  const feed = (bytes: Buffer | number[]) => incoming.push(Buffer.from(bytes))

  return { duplex, writes, feed }
}

test(
  'rtc-host offers the screen host’s H.264, sets its bitrate, and asks for each frame once it has room',
  { skip: process.platform === 'win32' },
  async () => {
    const binary = path.join(mkdtempSync(path.join(tmpdir(), 'rtc-host-')), 'rtc-host')

    writeFileSync(binary, FAKE)
    chmodSync(binary, 0o755)
    const { duplex, writes, feed } = screen()
    const said: string[] = []
    const host = new RtcHost(binary)

    host.start([{ urls: 'stun:x' }], duplex, (text) => said.push(text))
    feed(Buffer.from('RFB 003.008\n'))
    feed([1, 1])
    feed([0, 0, 0, 0])
    const init = Buffer.alloc(24)

    init.writeUInt16BE(4, 0)
    init.writeUInt16BE(2, 2)
    feed(init)
    await tick(300)
    assert.deepEqual(said, ['{"rtc":{"kind":"offer","servers":[{"urls":"stun:x"}]}}'])
    const encodings = () =>
      writes
        .filter((w) => w[0] === 2)
        .map((w) => Array.from({ length: w.readUInt16BE(2) }, (_, i) => w.readInt32BE(4 + i * 4)))

    assert.deepEqual(encodings(), [[50, -223]])
    host.signal({ kind: 'answer', sdp: 'y' })
    await tick()
    assert.deepEqual(encodings().at(-1), [50, -223, -26])
    assert.equal(said.at(-1), '{"input":{"k":"p","x":1,"y":1,"b":1}}')
    const requests = () => writes.filter((w) => w.length === 10 && w[0] === 3)
    const before = requests().length
    const unit = Buffer.from([0, 0, 0, 1, 0x65, 1])
    const header = Buffer.alloc(8)

    header.writeUInt32BE(unit.length)
    feed(
      Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 0, 4, 0, 2, 0, 0, 0, 50]), header, unit]),
    )
    await tick()
    assert.equal(requests().length, before + 1)
    assert.equal(requests().at(-1)?.[1], 1)
    let closed = false

    duplex.on('close', () => {
      closed = true
    })
    host.end()
    await tick()
    assert.equal(closed, true)
  },
)
