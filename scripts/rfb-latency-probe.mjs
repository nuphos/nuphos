// Measures a non-production computer's RFB endpoint as a viewer and prints one JSON line.
// Options mirror probe()'s: --socket PATH | --host H --port P | --spawn HOST-BINARY, --seconds,
// --warmup-seconds, --inflight, --input-every-ms, --encodings zrle,raw,h264, --rtt-ms, --mbps.
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Reader } from './rfb-link.mjs'

const ENCODINGS = {
  raw: 0,
  zrle: 16,
  h264: 50,
  desktopsize: -223,
  cursor: -239,
  fence: -312,
  continuous: -313,
}

/** Nearest-rank percentile of `values`, or null when there are none. */
export function percentile(values, p) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)

  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]
}

const summary = (values) => ({
  n: values.length,
  p50: percentile(values, 50),
  p95: percentile(values, 95),
})

const request = (incremental, width, height) => {
  const b = Buffer.alloc(10)

  b.writeUInt8(3, 0)
  b.writeUInt8(incremental ? 1 : 0, 1)
  b.writeUInt16BE(width, 6)
  b.writeUInt16BE(height, 8)

  return b
}

const pointer = (x, y) => Buffer.from([5, 0, x >> 8, x & 255, y >> 8, y & 255])

/** Reads one FramebufferUpdate after its type byte; returns its picture rectangles, cursor shapes and bytes. */
async function readUpdate(reader, bytesPerPixel) {
  const count = (await reader.take(3)).readUInt16BE(1)
  let rects = 0
  let cursors = 0
  let bytes = 4

  for (let i = 0; i < count; i++) {
    const head = await reader.take(12)
    const width = head.readUInt16BE(4)
    const height = head.readUInt16BE(6)
    const encoding = head.readInt32BE(8)
    let body = 0

    if (encoding === 0) body = width * height * bytesPerPixel
    else if (encoding === 16) body = (await reader.take(4)).readUInt32BE(0)
    else if (encoding === 50) {
      const length = (await reader.take(8)).readUInt32BE(0)

      body = length
      bytes += 8
    } else if (encoding === -239) {
      body = width * height * bytesPerPixel + Math.ceil(width / 8) * height
      cursors++
    } else if (encoding >= 0) throw new Error(`unexpected encoding ${String(encoding)}`)
    if (encoding >= 0) rects++
    if (encoding === 16) bytes += 4
    await reader.take(body)
    bytes += 12 + body
  }

  return { rects, cursors, bytes }
}

/** Starts a screen host on a socket of its own; resolves once it listens. */
async function spawnHost(binary) {
  const socketPath = path.join(mkdtempSync(path.join(tmpdir(), 'rfb-probe-')), 'screen.sock')
  const child = spawn(binary, [socketPath], { stdio: ['ignore', 'pipe', 'inherit'] })

  await new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`the host exited (${String(code)})`)))
    child.stdout.on('data', (chunk) => String(chunk).includes('listening') && resolve())
  })

  return { socketPath, stop: () => child.kill() }
}

/** RFB 3.8 with security None up to ServerInit; returns the screen's size and pixel width. */
async function handshake(conn, reader) {
  await reader.take(12)
  conn.write('RFB 003.008\n')
  const types = await reader.take((await reader.take(1)).readUInt8(0))

  if (!types.includes(1)) throw new Error('the computer does not offer security None')
  conn.write(Buffer.from([1]))
  if ((await reader.take(4)).readUInt32BE(0) !== 0) throw new Error('security failed')
  conn.write(Buffer.from([1]))
  const init = await reader.take(24)
  const width = init.readUInt16BE(0)
  const height = init.readUInt16BE(2)
  const bytesPerPixel = init.readUInt8(4) / 8

  await reader.take(init.readUInt32BE(20))

  return { width, height, bytesPerPixel }
}

/** Connects through the emulated link and sends SetEncodings; returns the session and screen. */
async function open({ target, encodings, rttMs, mbps }) {
  const conn = connect(target)
  const reader = new Reader(conn, { oneWayMs: rttMs / 2, bitsPerSecond: mbps * 1e6 })
  const write = conn.write.bind(conn)

  // What the probe sends reaches the host half a round trip later.
  if (rttMs) conn.write = (data) => setTimeout(() => conn.writable && write(data), rttMs / 2)

  await new Promise((resolve, reject) => conn.once('connect', resolve).once('error', reject))
  // A reset after the run ends is not a failure; a lost connection reaches the reads as 'closed'.
  conn.on('error', () => {})
  const screen = await handshake(conn, reader)
  const list = encodings.map((name) => ENCODINGS[name])
  const setEncodings = Buffer.alloc(4 + 4 * list.length)

  setEncodings.writeUInt8(2, 0)
  setEncodings.writeUInt16BE(list.length, 2)
  list.forEach((value, i) => setEncodings.writeInt32BE(value, 4 + 4 * i))
  conn.write(setEncodings)

  return { conn, reader, ...screen }
}

/** Reads a server fence and answers it as noVNC does: once everything before it is read. */
async function answerFence(conn, reader) {
  const head = await reader.take(8)
  const payload = await reader.take(head.readUInt8(7))
  const flags = head.readUInt32BE(3)

  if (!(flags & 0x8000_0000)) return
  const answer = Buffer.alloc(9 + payload.length)

  answer.writeUInt8(248, 0)
  answer.writeUInt32BE(flags & 3, 4)
  answer.writeUInt8(payload.length, 8)
  payload.copy(answer, 9)
  conn.write(answer)
}

// Frame delay is host write to probe read; input-to-frame is input-to-pixel on a still screen
// (rfb-latency-pattern.swift) and a lower bound on a moving one. Listing cursor counts shapes apart.
export async function probe({
  socket,
  host,
  port,
  spawn: binary,
  seconds = 10,
  warmupSeconds = 0,
  inflight = 1,
  inputEveryMs = 500,
  encodings = ['zrle', 'raw', 'h264'],
  rttMs = 0,
  mbps = 0,
}) {
  const spawned = binary ? await spawnHost(binary) : undefined
  const target = spawned?.socketPath ?? socket ?? { host, port }
  const { conn, reader, width, height, bytesPerPixel } = await open({
    target,
    encodings,
    rttMs,
    mbps,
  })

  conn.write(request(false, width, height))

  const started = performance.now()
  const measuring = () => performance.now() - started >= warmupSeconds * 1000
  const arrivals = []
  const sizes = []
  const delays = []
  const inputToFrame = []
  let pending = null
  let firstInput = null
  let firstCursorMs = null
  let cursorShapes = 0
  let continuous = false
  let sent = 0
  const end = started + (warmupSeconds + seconds) * 1000
  let ended = false
  const stop = setTimeout(() => {
    ended = true
    conn.destroy()
  }, end - started)
  const nextInput = setInterval(() => {
    if (!measuring()) return
    pending ??= performance.now()
    firstInput ??= pending
    sent++
    conn.write(pointer(sent % 2 ? width >> 2 : width >> 1, sent % 2 ? height >> 2 : height >> 1))
  }, inputEveryMs)

  try {
    // The first update answers the full request; the pull loop then keeps `inflight` incremental ones out.
    for (let i = 1; i < inflight; i++) conn.write(request(true, width, height))
    while (performance.now() < end) {
      const type = (await reader.take(1)).readUInt8(0)

      // EndOfContinuousUpdates: the host takes them, so frames are pushed from now on.
      if (type === 150) {
        if (!continuous)
          conn.write(
            Buffer.from([150, 1, 0, 0, 0, 0, width >> 8, width & 255, height >> 8, height & 255]),
          )
        continuous = true
        continue
      }
      if (type === 248) {
        await answerFence(conn, reader)
        continue
      }
      if (type !== 0) throw new Error(`unexpected server message ${String(type)}`)
      const update = await readUpdate(reader, bytesPerPixel)
      const now = performance.now()

      if (!continuous) conn.write(request(true, width, height))
      if (update.cursors && firstInput !== null) {
        cursorShapes++
        firstCursorMs ??= now - firstInput
      }
      if (update.rects === 0 || !measuring()) continue
      arrivals.push(now)
      sizes.push(update.bytes)
      delays.push(now - reader.writtenAt())
      if (pending !== null) {
        inputToFrame.push(now - pending)
        pending = null
      }
    }
  } catch (error) {
    // The stop timer closes the socket under a read still waiting on a quiet screen. It can fire just
    // before `performance.now()` reaches `end`, so ask the timer, not the clock.
    if (!ended) throw error
  } finally {
    clearInterval(nextInput)
    clearTimeout(stop)
    conn.destroy()
    spawned?.stop()
  }
  const gaps = arrivals.slice(1).map((at, i) => at - arrivals[i])
  const frameBytes = sizes.reduce((sum, size) => sum + size, 0)

  return {
    width,
    height,
    inflight,
    seconds,
    rttMs,
    mbps,
    continuous,
    frames: arrivals.length,
    fps: Number((arrivals.length / seconds).toFixed(1)),
    frameGapMs: summary(gaps),
    bytesPerFrame: arrivals.length ? Math.round(frameBytes / arrivals.length) : null,
    frameBytes: summary(sizes),
    kbps: Math.round((frameBytes * 8) / seconds / 1000),
    frameDelayMs: summary(delays),
    inputToFrameMs: summary(inputToFrame),
    cursorShapes,
    firstCursorMs,
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2)
  const option = (name, fallback) => {
    const at = args.indexOf(`--${name}`)

    return at < 0 ? fallback : args[at + 1]
  }
  const result = await probe({
    socket: option('socket'),
    host: option('host'),
    port: Number(option('port')),
    spawn: option('spawn'),
    seconds: Number(option('seconds', 10)),
    warmupSeconds: Number(option('warmup-seconds', 0)),
    inflight: Number(option('inflight', 1)),
    inputEveryMs: Number(option('input-every-ms', 500)),
    encodings: option('encodings', 'zrle,raw,h264').split(','),
    rttMs: Number(option('rtt-ms', 0)),
    mbps: Number(option('mbps', 0)),
  })

  console.log(JSON.stringify(result))
}
