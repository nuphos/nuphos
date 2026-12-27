import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { percentile, probe } from './rfb-latency-probe.mjs'

test('percentile is nearest-rank', () => {
  assert.equal(percentile([], 50), null)
  assert.equal(percentile([10, 20, 30, 40], 50), 20)
  assert.equal(percentile([10, 20, 30, 40], 95), 40)
})

/** A host that answers every incremental request with one Raw 2x1 rectangle after `delayMs`. */
function host(delayMs) {
  return createServer((socket) => {
    let stage = 0
    let buffer = Buffer.alloc(0)

    // The probe hangs up with frames still due; those late writes are not a failure.
    socket.on('error', () => {})
    socket.write('RFB 003.008\n')
    // The probe hangs up when its run ends, often with a frame still due or in flight.
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const need = [12, 1, 1, 0][stage] ?? { 2: 4, 3: 10, 5: 6 }[buffer[0]]

        if (stage === 3) break
        if (need === undefined || buffer.length < need) break
        buffer = buffer.subarray(need)
        if (stage === 0) socket.write(Buffer.from([1, 1]))
        if (stage === 1) socket.write(Buffer.alloc(4))
        if (stage === 2) {
          const init = Buffer.alloc(24 + 4)

          init.writeUInt16BE(100, 0)
          init.writeUInt16BE(100, 2)
          init.writeUInt8(32, 4)
          init.writeUInt32BE(4, 20)
          socket.write(init)
        }
        stage++
      }
      if (stage < 3) return
      while (buffer.length) {
        const sizes = { 2: 4, 3: 10, 5: 6 }
        const size = buffer[0] === 2 ? 4 + 4 * buffer.readUInt16BE(2) : sizes[buffer[0]]

        if (buffer.length < size) break
        const type = buffer[0]

        buffer = buffer.subarray(size)
        if (type !== 3) continue
        const rect = Buffer.alloc(4 + 12 + 8)

        rect.writeUInt16BE(1, 2)
        rect.writeUInt16BE(2, 8)
        rect.writeUInt16BE(1, 10)
        setTimeout(() => socket.writable && socket.write(rect), delayMs)
      }
    })
  })
}

/** Serves `host` on a socket of its own, and takes it down when `t` ends, passed or failed. */
async function listen(t, delayMs) {
  const socketPath = path.join(mkdtempSync(path.join(tmpdir(), 'rfb-probe-')), 'host.sock')
  const server = host(delayMs)
  const sockets = []

  server.on('connection', (socket) => sockets.push(socket))
  t.after(() => {
    server.close()
    sockets.forEach((socket) => socket.destroy())
  })
  await new Promise((resolve) => server.listen(socketPath, resolve))

  return socketPath
}

const options = { timeout: 10_000 }

test('probe reports frames and input-to-frame time from a fake host', options, async (t) => {
  const socketPath = await listen(t, 20)
  const result = await probe({
    socket: socketPath,
    seconds: 1,
    inputEveryMs: 200,
    encodings: ['raw'],
  })

  assert.ok(result.frames >= 10, `frames ${String(result.frames)}`)
  assert.ok(result.frameGapMs.p50 >= 15 && result.frameGapMs.p50 < 100)
  assert.ok(result.inputToFrameMs.n >= 3)
  assert.equal(result.bytesPerFrame, 24)
})

test('probe delays both directions by half the round trip it is given', options, async (t) => {
  const socketPath = await listen(t, 0)
  const result = await probe({
    socket: socketPath,
    seconds: 1.5,
    inputEveryMs: 300,
    encodings: ['raw'],
    rttMs: 100,
  })

  // One request in flight: a frame each round trip, each 50 ms on its way.
  assert.ok(result.frames >= 8 && result.frames <= 16, `frames ${String(result.frames)}`)
  assert.ok(result.frameGapMs.p50 >= 95, `gap ${String(result.frameGapMs.p50)}`)
  assert.ok(
    result.frameDelayMs.p50 >= 48 && result.frameDelayMs.p50 < 80,
    `delay ${String(result.frameDelayMs.p50)}`,
  )
})
