import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { sessionFile } from './desktop-pool.ts'
import { RtcHost } from './rtc-host.ts'
import { VncStream } from './vnc-stream.ts'

import type { Socket } from 'node:net'

const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))
const open = JSON.stringify({ t: 'open', sessionId: 's1', display: 2, viewer: 'u1' })
const config = JSON.stringify({
  t: 'rtc',
  rtc: { kind: 'config', iceServers: [{ urls: 'stun:x' }] },
})

/** An RFB screen of 2×1 pixels that needs no authentication, and every connection made to it. */
async function screen() {
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))

  mkdirSync(path.join(pool, '2.xdg'))
  writeFileSync(sessionFile(pool, 's1'), JSON.stringify({ sessionId: 's1', pid: process.pid }))
  const clients: Socket[] = []
  const server = createServer((socket) => {
    clients.push(socket)
    socket.write('RFB 003.008\n')
    socket.once('data', () => {
      socket.write(Buffer.from([1, 1]))
      socket.once('data', () => {
        socket.write(Buffer.alloc(4))
        socket.once('data', () => {
          const init = Buffer.alloc(24)

          init.writeUInt16BE(2, 0)
          init.writeUInt16BE(1, 2)
          socket.write(init)
          // The format and encodings come with the first update request; answer that one.
          socket.once('data', () =>
            socket.write(
              Buffer.concat([
                Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0]),
                Buffer.from([1, 2, 3, 0, 4, 5, 6, 0]),
              ]),
            ),
          )
        })
      })
    })
  })

  await new Promise<void>((resolve) => server.listen(path.join(pool, '2.xdg', 'vnc'), resolve))

  return { pool, clients, server }
}

/**
 * Stands in for rtc-host: it offers on the ICE servers, says back the texts a signal carries in
 * `say`, wants the next frame after each update, and writes each frame it takes to its log.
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
    require('node:fs').appendFileSync(log, type + ':' + payload.toString('hex') + '\\n')
    if (type === 'c') send('t', Buffer.from(JSON.stringify({ rtc: { kind: 'offer', sdp: 'v=0' } })))
    if (type === 's') for (const text of JSON.parse(payload).say ?? []) send('t', Buffer.from(text))
    if (type === 'e') send('w', Buffer.alloc(0))
    if (type === 's' && JSON.parse(payload).connected) send('q', Buffer.from([6]))
  }
})
`

function host() {
  const dir = mkdtempSync(path.join(tmpdir(), 'rtc-host-'))
  const binary = path.join(dir, 'rtc-host')
  const log = path.join(dir, 'frames')

  writeFileSync(binary, FAKE)
  chmodSync(binary, 0o755)
  writeFileSync(log, '')
  const frames = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(':') as [string, string])

  return { frames, peer: () => new RtcHost(binary, [log]) }
}

/** The viewer's texts on the stream, which carry its RFB bytes otherwise. */
function texts(stream: VncStream) {
  const messages: string[] = []

  stream.addEventListener('message', (event) => {
    if (String(event.data).startsWith('{')) messages.push(String(event.data))
  })

  return messages
}

const skip = process.platform === 'win32'

test(
  'a viewer who sends the config gets the screen offered from its pixels, and its signals both ways',
  { skip },
  async () => {
    const { pool, clients, server } = await screen()
    const fake = host()
    const stream = new VncStream(pool, undefined, undefined, undefined, fake.peer)
    const messages = texts(stream)

    await tick()
    stream.send(open)
    stream.send(config)
    await tick(300)
    // The viewer's own connection to the screen, and the peer's.
    assert.equal(clients.length, 2)
    assert.deepEqual(messages, ['{"rtc":{"kind":"offer","sdp":"v=0"}}'])
    // The pixels come as R, G, B, A with the alpha an RFB screen leaves empty made opaque.
    assert.deepEqual(fake.frames(), [
      ['c', Buffer.from('[{"urls":"stun:x"}]').toString('hex')],
      ['z', '00020001'],
      ['r', '0000000000020001010203ff040506ff'],
      ['e', ''],
    ])
    stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'answer', sdp: 'v=0' } }))
    await tick()
    assert.deepEqual(fake.frames().at(-1), [
      's',
      Buffer.from('{"kind":"answer","sdp":"v=0"}').toString('hex'),
    ])
    stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'bye' } }))
    await tick()
    assert.equal(clients[1]?.destroyed, true)
    stream.close()
    server.close()
  },
)

test(
  'a peer that ends on its own tells the viewer, who goes back to the RFB bytes at once',
  { skip },
  async () => {
    const { pool, clients, server } = await screen()
    const fake = host()
    const stream = new VncStream(pool, undefined, undefined, undefined, fake.peer)
    const messages = texts(stream)

    await tick()
    stream.send(open)
    stream.send(config)
    await tick(300)
    // What rtc-host's end does: its connection to the screen closes.
    clients[1]?.destroy()
    await tick()
    assert.deepEqual(messages.at(-1), '{"rtc":{"kind":"bye"}}')
    // The viewer's own RFB connection stays.
    assert.equal(stream.readyState, 1)
    stream.close()
    server.close()
  },
)

test('without a peer to make signals change nothing, and before the desktop opens they end the stream', async () => {
  const { pool, clients, server } = await screen()
  const plain = new VncStream(pool)
  const early = new VncStream(pool, undefined, undefined, undefined, () => assert.fail('no peer'))

  await tick()
  early.send(config)
  plain.send(open)
  plain.send(config)
  await tick(200)
  assert.equal(clients.length, 1)
  assert.equal(plain.readyState, 1)
  assert.equal(early.readyState, 3)
  plain.close()
  early.close()
  server.close()
})

test("the viewer's input reaches the screen only while they hold control", { skip }, async () => {
  const { pool, clients, server } = await screen()
  const fake = host()
  const stream = new VncStream(pool, undefined, undefined, undefined, fake.peer)
  const input = '{"input":"{\\"k\\":\\"p\\",\\"x\\":3,\\"y\\":4,\\"b\\":1}"}'
  const pointer = Buffer.from([5, 1, 0, 3, 0, 4])
  const seen: Buffer[] = []
  const say = (...lines: string[]) =>
    stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'candidate', say: lines } }))
  const until = async (done: () => boolean) => {
    for (let waited = 0; !done() && waited < 5000; waited += 20) await tick(20)
    assert.ok(done(), 'timed out')
  }

  // Close in finally: a failed assertion must not leave the stream and server holding the process open.
  try {
    await tick()
    stream.send(open)
    stream.send(config)
    // The host answering means the viewer connection is up and its handshake traffic is behind us.
    await until(() => fake.frames().some(([type]) => type === 'e'))
    await tick()
    clients[1]?.on('data', (chunk: Buffer) => seen.push(chunk))
    say(input)
    await tick()
    assert.equal(seen.length, 0)
    stream.send(JSON.stringify({ t: 'control', owner: 'human' }))
    say(input, '{"input":"junk"}')
    await until(() => Buffer.concat(seen).length >= pointer.length)
    await tick()
    assert.deepEqual(Buffer.concat(seen), pointer)
    stream.send(JSON.stringify({ t: 'control', owner: 'agent' }))
    say(input)
    await tick()
    assert.deepEqual(Buffer.concat(seen), pointer)
  } finally {
    stream.close()
    server.close()
  }
})

test(
  "once the viewer is connected over WebRTC, its window fit and input go to the peer's connection",
  { skip },
  async () => {
    const { pool, clients, server } = await screen()
    const fake = host()
    const stream = new VncStream(pool, undefined, undefined, undefined, fake.peer)
    // SetDesktopSize for one window of 400×300 (screen 1), then a pointer event, as the viewer sends them.
    const fit = Buffer.from([
      251, 0, 1, 144, 1, 44, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 144, 1, 44, 0, 0, 0, 0,
    ])
    const pointer = Buffer.from([5, 0, 0, 3, 0, 4])
    const own: Buffer[] = []
    const peers: Buffer[] = []
    const until = async (done: () => boolean) => {
      for (let waited = 0; !done() && waited < 5000; waited += 20) await tick(20)
    }

    try {
      await tick()
      stream.send(open)
      stream.send(config)
      await until(() => fake.frames().some(([type]) => type === 'e'))
      await tick()
      clients[0]?.on('data', (chunk: Buffer) => own.push(chunk))
      clients[1]?.on('data', (chunk: Buffer) => peers.push(chunk))
      // Until the viewer connects it watches the picture of its own connection, and fits that.
      stream.send(fit.toString('base64'))
      await until(() => Buffer.concat(own).length >= fit.length)
      assert.deepEqual(Buffer.concat(own), fit)
      assert.deepEqual(Buffer.concat(peers), Buffer.alloc(0))
      own.length = 0
      stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'answer', connected: true } }))
      await until(() => fake.frames().some(([type]) => type === 's'))
      await tick(100)
      peers.length = 0
      stream.send(fit.toString('base64'))
      stream.send(pointer.toString('base64'))
      await until(() => Buffer.concat(peers).length >= fit.length + pointer.length)
      await tick()
      // The window is fitted where the picture comes from, and pointed at in its coordinates (#7903).
      assert.deepEqual(Buffer.concat(peers), Buffer.concat([fit, pointer]))
      assert.deepEqual(Buffer.concat(own), Buffer.alloc(0))
      // Once the peer ends, the viewer's own connection carries the picture again, and the fit with it.
      stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'bye' } }))
      await tick()
      stream.send(fit.toString('base64'))
      await until(() => Buffer.concat(own).length >= fit.length)
      assert.deepEqual(Buffer.concat(own), fit)
    } finally {
      stream.close()
      server.close()
    }
  },
)
