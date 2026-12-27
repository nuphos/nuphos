import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { pixelPeers, RtcHost } from './rtc-host.ts'

import type { Duplex } from 'node:stream'

const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Stands in for rtc-host: it offers once it has the ICE servers, connects on the viewer's answer
 * (a bitrate level, a keyframe, then the viewer's click), and wants the next frame after each one.
 * Given a path, as rtc-host is OpenH264's, it writes there each frame it takes: its type and size.
 */
const FAKE = `#!/usr/bin/env node
const log = process.argv[2]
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
    if (log) require('node:fs').appendFileSync(log, type + payload.length + ' ')
    if (type === 'c') send('t', Buffer.from(JSON.stringify({ rtc: { kind: 'offer', servers: JSON.parse(payload) } })))
    if (type === 's') {
      send('q', Buffer.from([6]))
      send('k', Buffer.alloc(0))
      send('t', Buffer.from('{"input":{"k":"p","x":1,"y":1,"b":1}}'))
    }
    if (type === 'v' || type === 'e') send('w', Buffer.alloc(0))
  }
})
`

function fake() {
  const binary = path.join(mkdtempSync(path.join(tmpdir(), 'rtc-host-')), 'rtc-host')

  writeFileSync(binary, FAKE)
  chmodSync(binary, 0o755)

  return binary
}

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
    const { duplex, writes, feed } = screen()
    const said: string[] = []
    const host = new RtcHost(fake())
    let connected = false

    host.start(
      [{ urls: 'stun:x' }],
      duplex,
      (text) => said.push(text),
      () => {
        connected = true
      },
    )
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
    assert.equal(connected, false)
    host.signal({ kind: 'answer', sdp: 'y' })
    await tick()
    assert.deepEqual(encodings().at(-1), [50, -223, -26])
    assert.equal(connected, true)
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

test(
  'rtc-host takes a Linux screen’s pixels and encodes each update once all of it is in',
  { skip: process.platform === 'win32' },
  async () => {
    const log = path.join(mkdtempSync(path.join(tmpdir(), 'rtc-host-log-')), 'frames')
    const { duplex, writes, feed } = screen()
    const host = new RtcHost(fake(), [log])

    host.start(
      [],
      duplex,
      () => {},
      () => {},
    )
    feed(Buffer.from('RFB 003.008\n'))
    feed([1, 1])
    feed([0, 0, 0, 0])
    const init = Buffer.alloc(24)

    init.writeUInt16BE(4, 0)
    init.writeUInt16BE(2, 2)
    feed(init)
    await tick()
    const requests = () => writes.filter((w) => w.length === 10 && w[0] === 3)
    const before = requests().length
    // Xvnc answers with Raw rectangles: two of one update, 2x1 and 2x2 pixels.
    const rect = (x: number, y: number, w: number, h: number) => {
      const head = Buffer.alloc(12)

      head.writeUInt16BE(x, 0)
      head.writeUInt16BE(y, 2)
      head.writeUInt16BE(w, 4)
      head.writeUInt16BE(h, 6)

      return Buffer.concat([head, Buffer.alloc(w * h * 4, 7)])
    }

    feed(Buffer.concat([Buffer.from([0, 0, 0, 2]), rect(0, 0, 2, 1), rect(2, 0, 2, 2)]))
    await tick(200)
    assert.equal(readFileSync(log, 'utf8'), 'c2 z4 r16 r24 e0 ')
    assert.equal(requests().length, before + 1)
    assert.equal(requests().at(-1)?.[1], 1)
    host.end()
  },
)

test(
  'a pool’s screens have peers once rtc-host has OpenH264, and never where it fails or is off',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rtc-host-'))
    const binary = (name: string, script: string) => {
      const file = path.join(dir, name)

      writeFileSync(file, `#!/bin/sh\n${script}\n`)
      chmodSync(file, 0o755)

      return file
    }
    const good = binary('good', '[ "$1" = openh264 ] && echo "$2/libopenh264.so"')
    const bad = binary('bad', 'echo "OpenH264 does not match its SHA-256" >&2; exit 1')
    let ready = 0
    const peers = pixelPeers(good, path.join(dir, 'lib'), () => ready++)
    const failed = pixelPeers(bad, dir, () => ready++)
    const off = pixelPeers(good, dir, () => ready++, { NUPHOS_OPENH264: 'off' })
    const missing = pixelPeers(path.join(dir, 'none'), dir, () => ready++)

    assert.equal(peers(), undefined)
    await tick(300)
    assert.equal(ready, 1)
    assert.ok(peers()?.() instanceof RtcHost)
    assert.equal(failed(), undefined)
    assert.equal(off(), undefined)
    assert.equal(missing(), undefined)
  },
)
