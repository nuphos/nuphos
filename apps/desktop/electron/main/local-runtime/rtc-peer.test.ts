import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { sessionFile } from './desktop-pool.ts'
import { openRtcHelper, RtcPeer } from './rtc-peer.ts'
import { VncStream } from './vnc-stream.ts'

import type { Helper } from './browser-video.ts'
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

function helper() {
  const scripts: string[] = []
  const state = { closed: false, out: [] as string[] }
  const page: Helper = {
    evaluate: (script) => {
      scripts.push(script)

      return Promise.resolve(script === 'rtc.take()' ? state.out.splice(0) : undefined)
    },
    close: () => {
      state.closed = true
    },
  }

  return { scripts, state, peer: () => new RtcPeer(() => Promise.resolve(page)) }
}

test('a viewer who sends the config gets the screen as an offered track, and its signals both ways', async () => {
  const { pool, clients, server } = await screen()
  const fake = helper()
  const stream = new VncStream(pool, undefined, undefined, undefined, fake.peer)
  const messages: string[] = []

  stream.addEventListener('message', (event) => {
    // The viewer's own RFB bytes pass as before.
    if (String(event.data).startsWith('{')) messages.push(String(event.data))
  })
  await tick()
  stream.send(open)
  stream.send(config)
  await tick(200)
  // The viewer's own connection to the screen, and the peer's.
  assert.equal(clients.length, 2)
  assert.equal(fake.scripts[1], 'rtc.start([{"urls":"stun:x"}])')
  assert.ok(fake.scripts.includes('rtc.size(2,1)'))
  // The pixels come as R, G, B, A with the alpha an RFB screen leaves empty made opaque.
  assert.ok(
    fake.scripts.includes(
      `rtc.rect(0,0,2,1,'${Buffer.from([1, 2, 3, 255, 4, 5, 6, 255]).toString('base64')}')`,
    ),
  )
  fake.state.out.push('{"rtc":{"kind":"offer","sdp":"v=0"}}')
  await tick()
  assert.deepEqual(messages, ['{"rtc":{"kind":"offer","sdp":"v=0"}}'])
  stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'answer', sdp: 'v=0' } }))
  await tick()
  assert.ok(fake.scripts.includes('rtc.signal({"kind":"answer","sdp":"v=0"})'))
  stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'bye' } }))
  await tick()
  assert.equal(fake.state.closed, true)
  assert.equal(clients[1]?.destroyed, true)
  stream.close()
  server.close()
})

test('a peer that ends on its own tells the viewer, who goes back to the RFB bytes at once', async () => {
  const { pool, clients, server } = await screen()
  const fake = helper()
  const stream = new VncStream(pool, undefined, undefined, undefined, fake.peer)
  const messages: string[] = []

  stream.addEventListener('message', (event) => {
    if (String(event.data).startsWith('{')) messages.push(String(event.data))
  })
  await tick()
  stream.send(open)
  stream.send(config)
  await tick(200)
  // What a Mac's rtc-host does when it dies: its connection to the screen closes.
  clients[1]?.destroy()
  await tick()
  assert.deepEqual(messages, ['{"rtc":{"kind":"bye"}}'])
  assert.equal(fake.state.closed, true)
  // The viewer's own RFB connection stays.
  assert.equal(stream.readyState, 1)
  stream.close()
  assert.deepEqual(messages, ['{"rtc":{"kind":"bye"}}'])
  server.close()
})

test('without a peer to make signals change nothing, and before the desktop opens they end the stream', async () => {
  const { pool, clients, server } = await screen()
  const plain = new VncStream(pool)
  const fake = helper()
  const early = new VncStream(pool, undefined, undefined, undefined, fake.peer)

  await tick()
  early.send(config)
  plain.send(open)
  plain.send(config)
  await tick(200)
  assert.equal(clients.length, 1)
  assert.deepEqual(fake.scripts, [])
  assert.equal(plain.readyState, 1)
  assert.equal(early.readyState, 3)
  plain.close()
  early.close()
  server.close()
})

test('a page that fails to open ends the peer and a later bye or signal does nothing', async () => {
  const peer = new RtcPeer(() => Promise.reject(new Error('No browser')))

  peer.start([])
  assert.deepEqual(await peer.drain(), [])
  await peer.rect(0, 0, 1, 1, Buffer.alloc(4))
  peer.signal({ kind: 'bye' })
  peer.end()
})

test('a page still opening when the peer ends is closed as soon as it opens', async () => {
  let closed = false
  let opened: (page: Helper) => void = () => {}
  const peer = new RtcPeer(
    () =>
      new Promise<Helper>((resolve) => {
        opened = resolve
      }),
  )

  peer.start([])
  peer.end()
  opened({
    evaluate: () => Promise.resolve(),
    close: () => {
      closed = true
    },
  })
  await tick()
  assert.equal(closed, true)
})

test('a browser whose page never opens is quit, and its profile removed', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rtc-'))
  const browser = path.join(dir, 'browser')

  // Reads the debugging pipe like a browser would, and leaves a mark once it closes.
  writeFileSync(browser, `#!/bin/sh\ncat <&3 >/dev/null\ntouch ${path.join(dir, 'exited')}\n`)
  chmodSync(browser, 0o755)
  await assert.rejects(openRtcHelper(browser, path.join(dir, 'profile'), 200)(), /did not open/u)
  await tick(300)
  assert.equal(existsSync(path.join(dir, 'exited')), true)
})

test("the viewer's input reaches the screen only while they hold control", async () => {
  const { pool, clients, server } = await screen()
  const fake = helper()
  const stream = new VncStream(pool, undefined, undefined, undefined, fake.peer)
  const input = '{"input":"{\\"k\\":\\"p\\",\\"x\\":3,\\"y\\":4,\\"b\\":1}"}'
  const pointer = Buffer.from([5, 1, 0, 3, 0, 4])
  const seen: Buffer[] = []

  await tick()
  stream.send(open)
  stream.send(config)
  await tick(200)
  clients[1]?.on('data', (chunk: Buffer) => seen.push(chunk))
  fake.state.out.push(input)
  await tick()
  assert.equal(seen.length, 0)
  stream.send(JSON.stringify({ t: 'control', owner: 'human' }))
  fake.state.out.push(input, '{"input":"junk"}')
  await tick()
  assert.deepEqual(Buffer.concat(seen), pointer)
  stream.send(JSON.stringify({ t: 'control', owner: 'agent' }))
  fake.state.out.push(input)
  await tick()
  assert.deepEqual(Buffer.concat(seen), pointer)
  stream.close()
  server.close()
})

test('a browser that exits while its signals are collected ends the peer', async () => {
  let closed = false
  const peer = new RtcPeer(() =>
    Promise.resolve({
      evaluate: (script) =>
        script === 'rtc.take()'
          ? Promise.reject(new Error('The browser exited.'))
          : Promise.resolve(),
      close: () => {
        closed = true
      },
    } satisfies Helper),
  )

  peer.start([])
  assert.deepEqual(await peer.drain(), [])
  assert.equal(closed, true)
})
