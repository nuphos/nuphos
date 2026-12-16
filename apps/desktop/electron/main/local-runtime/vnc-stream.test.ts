import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'

import { sessionFile } from './desktop-pool.ts'
import { VncStream } from './vnc-stream.ts'

import type { Socket } from 'node:net'

const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

test('bridges frames to the display’s own RFB socket and holds the desktop while a human has it', async () => {
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))

  mkdirSync(path.join(pool, '2.xdg'))
  writeFileSync(sessionFile(pool, 's1'), JSON.stringify({ sessionId: 's1', pid: process.pid }))
  const received: Buffer[] = []
  let client: Socket | undefined
  const server = createServer((socket) => {
    client = socket
    socket.on('data', (chunk) => received.push(chunk))
    socket.write('RFB 003.008\n')
  })

  await new Promise<void>((resolve) => server.listen(path.join(pool, '2.xdg', 'vnc'), resolve))
  const stream = new VncStream(pool)
  const messages: string[] = []
  let closed = false

  stream.addEventListener('message', (event) => messages.push(String(event.data)))
  stream.addEventListener('close', () => {
    closed = true
  })
  await tick()
  assert.equal(stream.readyState, 1)
  stream.send(JSON.stringify({ t: 'open', sessionId: 's1', display: 2, viewer: 'u 1' }))
  await tick()
  assert.deepEqual(messages, ['RFB 003.008\n'])
  stream.send(Buffer.from('hello').toString('base64'))
  await tick()
  assert.equal(Buffer.concat(received).toString(), 'hello')
  const control = path.join(pool, '2.xdg', 'instabox-control')

  stream.send(JSON.stringify({ t: 'control', owner: 'human' }))
  assert.match(readFileSync(control, 'utf8'), /^human u1 \d+\n$/u)
  stream.send(JSON.stringify({ t: 'control', owner: 'agent' }))
  assert.equal(readFileSync(control, 'utf8'), 'agent\n')
  stream.send(JSON.stringify({ t: 'control', owner: 'human' }))
  stream.close()
  assert.equal(readFileSync(control, 'utf8'), 'agent\n')
  assert.equal(closed, true)
  await tick()
  assert.equal(client?.destroyed, true)
  server.close()
})

test('a session not using the desktop, or an unknown frame first, ends the stream', async () => {
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))

  writeFileSync(sessionFile(pool, 's2'), JSON.stringify({ sessionId: 's2', pid: process.pid }))
  for (const first of [
    JSON.stringify({ t: 'open', sessionId: 's1', display: 2, viewer: 'u1' }),
    '{"t":"control","owner":"human"}',
  ]) {
    let connected = false
    const stream = new VncStream(pool, () => {
      connected = true

      return connect(path.join(pool, 'vnc.sock'))
    })
    let closed = false

    stream.addEventListener('close', () => {
      closed = true
    })
    await tick()
    stream.send(first)
    assert.equal(closed, true, first)
    assert.equal(connected, false, first)
  }
})

test('a viewer whose session stopped using the desktop is cut off and leaves its control alone', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))
  const record = sessionFile(pool, 'a')
  const control = path.join(pool, '0.xdg', 'instabox-control')

  mkdirSync(path.join(pool, '0.xdg'))
  writeFileSync(record, JSON.stringify({ sessionId: 'a' }))
  let client: Socket | undefined
  const server = createServer((socket) => {
    client = socket
  })

  await new Promise<void>((resolve) => server.listen(path.join(pool, 'vnc.sock'), resolve))
  const stream = new VncStream(pool, () => connect(path.join(pool, 'vnc.sock')))
  let closed = false

  stream.addEventListener('close', () => {
    closed = true
  })
  await tick()
  stream.send(JSON.stringify({ t: 'open', sessionId: 'a', display: 0, viewer: 'ua' }))
  stream.send(JSON.stringify({ t: 'control', owner: 'human' }))
  await tick()
  // A stops using the desktop while its viewer still watches; B's viewer holds it.
  rmSync(record)
  writeFileSync(control, 'human ub 1\n')
  mock.timers.tick(60_000)
  await tick()
  assert.equal(closed, true)
  assert.equal(client?.destroyed, true)
  assert.equal(readFileSync(control, 'utf8'), 'human ub 1\n')
  // Not written back.
  assert.equal(existsSync(record), false)
  // Nothing renews a human hold for A afterwards.
  mock.timers.tick(60_000)
  assert.equal(readFileSync(control, 'utf8'), 'human ub 1\n')
  mock.timers.reset()
  server.close()
})

test('no byte passes either way once the check interval passes after the session stopped using the desktop', async () => {
  mock.timers.enable({ apis: ['Date'] })
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))
  const record = sessionFile(pool, 'a')

  writeFileSync(record, JSON.stringify({ sessionId: 'a' }))
  const received: Buffer[] = []
  let client: Socket | undefined
  const server = createServer((socket) => {
    client = socket
    socket.on('data', (chunk) => received.push(chunk))
  })

  await new Promise<void>((resolve) => server.listen(path.join(pool, 'vnc.sock'), resolve))
  const stream = new VncStream(pool, () => connect(path.join(pool, 'vnc.sock')))
  const messages: string[] = []
  let closed = false

  stream.addEventListener('message', (event) => messages.push(String(event.data)))
  stream.addEventListener('close', () => {
    closed = true
  })
  await tick()
  stream.send(JSON.stringify({ t: 'open', sessionId: 'a', display: 0, viewer: 'ua' }))
  await tick()
  stream.send(Buffer.from('a1').toString('base64'))
  client?.write('s1')
  await tick()
  assert.equal(Buffer.concat(received).toString(), 'a1')
  assert.deepEqual(messages, ['s1'])
  // No timer runs: once the interval since the last check has passed, the next byte in either direction
  // finds A's record gone.
  rmSync(record)
  mock.timers.tick(200)
  client?.write('s2')
  await tick()
  stream.send(Buffer.from('a2').toString('base64'))
  await tick()
  assert.equal(closed, true)
  assert.equal(Buffer.concat(received).toString(), 'a1')
  assert.deepEqual(messages, ['s1'])
  mock.timers.reset()
  server.close()
})

test('a write from the viewer alone, with the server silent, is refused once the session left', async () => {
  mock.timers.enable({ apis: ['Date'] })
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))
  const record = sessionFile(pool, 'a')

  writeFileSync(record, JSON.stringify({ sessionId: 'a' }))
  const received: Buffer[] = []
  const server = createServer((socket) => socket.on('data', (chunk) => received.push(chunk)))

  await new Promise<void>((resolve) => server.listen(path.join(pool, 'vnc.sock'), resolve))
  const stream = new VncStream(pool, () => connect(path.join(pool, 'vnc.sock')))

  await tick()
  stream.send(JSON.stringify({ t: 'open', sessionId: 'a', display: 0, viewer: 'ua' }))
  await tick()
  rmSync(record)
  mock.timers.tick(200)
  stream.send(Buffer.from('a1').toString('base64'))
  await tick()
  assert.equal(stream.readyState, 3)
  assert.equal(Buffer.concat(received).length, 0)
  mock.timers.reset()
  server.close()
})

test('the session record is checked at most once per interval while bytes flow', async () => {
  mock.timers.enable({ apis: ['Date'] })
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))
  const record = sessionFile(pool, 'a')

  writeFileSync(record, JSON.stringify({ sessionId: 'a' }))
  const received: Buffer[] = []
  const server = createServer((socket) => socket.on('data', (chunk) => received.push(chunk)))

  await new Promise<void>((resolve) => server.listen(path.join(pool, 'vnc.sock'), resolve))
  const stream = new VncStream(pool, () => connect(path.join(pool, 'vnc.sock')))
  let closed = false

  stream.addEventListener('close', () => {
    closed = true
  })
  await tick()
  stream.send(JSON.stringify({ t: 'open', sessionId: 'a', display: 0, viewer: 'ua' }))
  await tick()
  rmSync(record)
  // Within the interval no check runs, so this byte still reaches the screen.
  stream.send(Buffer.from('a1').toString('base64'))
  await tick()
  assert.equal(closed, false)
  assert.equal(Buffer.concat(received).toString(), 'a1')
  // The next check after the interval finds the record gone.
  mock.timers.tick(100)
  stream.send(Buffer.from('a2').toString('base64'))
  await tick()
  assert.equal(closed, true)
  assert.equal(Buffer.concat(received).toString(), 'a1')
  mock.timers.reset()
  server.close()
})

test('a control write within the check interval reads the record instead of the cached confirmation', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const pool = mkdtempSync(path.join(tmpdir(), 'pool-'))
  const record = sessionFile(pool, 'a')
  const control = path.join(pool, '0.xdg', 'instabox-control')

  mkdirSync(path.join(pool, '0.xdg'))
  writeFileSync(record, JSON.stringify({ sessionId: 'a' }))
  const server = createServer()

  await new Promise<void>((resolve) => server.listen(path.join(pool, 'vnc.sock'), resolve))
  const stream = new VncStream(pool, () => connect(path.join(pool, 'vnc.sock')))

  await tick()
  stream.send(JSON.stringify({ t: 'open', sessionId: 'a', display: 0, viewer: 'ua' }))
  await tick()
  // A frame confirms the record; inside the interval the frame path would trust that confirmation.
  stream.send(Buffer.from('a1').toString('base64'))
  // A stops using the desktop and B's viewer holds it.
  rmSync(record)
  writeFileSync(control, 'human ub 1\n')
  stream.send(JSON.stringify({ t: 'control', owner: 'human' }))
  assert.equal(readFileSync(control, 'utf8'), 'human ub 1\n')
  // Closing within the interval must not hand B's hold back to the agents either.
  stream.close()
  assert.equal(readFileSync(control, 'utf8'), 'human ub 1\n')
  mock.timers.reset()
  server.close()
})
