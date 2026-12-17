// Measures a remote desktop's RFB endpoint from a viewer's side: frame rate, the gap between
// frames, and how long after a pointer event the next frame arrives. Point it at a non-production
// computer only, over the path being measured (a Linux computer's Xvnc socket, a Mac host's socket, or a
// forwarded TCP port).
//
//   node scripts/rfb-latency-probe.mjs (--socket PATH | --host H --port P) [--seconds 10]
//     [--inflight 1] [--input-every-ms 500] [--encodings zrle,raw,h264]
//
// It prints one JSON line. "inputToFrameMs" is the time from a pointer event to the next frame
// that follows it: a lower bound on input-to-pixel, since a frame already in flight can answer
// first. Measure an otherwise idle screen, and report the same options before and after a change.
import { connect } from 'node:net'
import { pathToFileURL } from 'node:url'

const ENCODINGS = { raw: 0, zrle: 16, h264: 50 }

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

/** Reads exact byte counts from a socket. */
class Reader {
  chunks = []
  size = 0
  waiting = null
  closed = false

  constructor(socket) {
    socket.on('data', (chunk) => {
      this.chunks.push(chunk)
      this.size += chunk.length
      this.waiting?.()
    })
    socket.on('close', () => {
      this.closed = true
      this.waiting?.()
    })
  }

  async take(count) {
    while (this.size < count) {
      if (this.closed) throw new Error('connection closed')
      await new Promise((resolve) => (this.waiting = resolve))
    }
    const all = Buffer.concat(this.chunks)

    this.chunks = [all.subarray(count)]
    this.size = all.length - count

    return all.subarray(0, count)
  }
}

const request = (incremental, width, height) => {
  const b = Buffer.alloc(10)

  b.writeUInt8(3, 0)
  b.writeUInt8(incremental ? 1 : 0, 1)
  b.writeUInt16BE(width, 6)
  b.writeUInt16BE(height, 8)

  return b
}

const pointer = (x, y) => Buffer.from([5, 0, x >> 8, x & 255, y >> 8, y & 255])

/** Reads one FramebufferUpdate after its type byte; returns its rectangle count and bytes. */
async function readUpdate(reader, bytesPerPixel) {
  const rects = (await reader.take(3)).readUInt16BE(1)
  let bytes = 4

  for (let i = 0; i < rects; i++) {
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
    } else if (encoding >= 0) throw new Error(`unexpected encoding ${String(encoding)}`)
    if (encoding === 16) bytes += 4
    await reader.take(body)
    bytes += 12 + body
  }

  return { rects, bytes }
}

export async function probe({
  socket,
  host,
  port,
  seconds = 10,
  inflight = 1,
  inputEveryMs = 500,
  encodings = ['zrle', 'raw', 'h264'],
}) {
  const conn = socket ? connect(socket) : connect({ host, port })
  const reader = new Reader(conn)

  await new Promise((resolve, reject) => conn.once('connect', resolve).once('error', reject))
  // A reset after the run ends is not a failure; a lost connection reaches the reads as 'closed'.
  conn.on('error', () => {})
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
  const list = encodings.map((name) => ENCODINGS[name])
  const setEncodings = Buffer.alloc(4 + 4 * list.length)

  setEncodings.writeUInt8(2, 0)
  setEncodings.writeUInt16BE(list.length, 2)
  list.forEach((value, i) => setEncodings.writeInt32BE(value, 4 + 4 * i))
  conn.write(setEncodings)
  conn.write(request(false, width, height))

  const arrivals = []
  const inputToFrame = []
  let frameBytes = 0
  let pending = null
  let sent = 0
  const end = performance.now() + seconds * 1000
  const stop = setTimeout(() => conn.destroy(), seconds * 1000)
  const nextInput = setInterval(() => {
    pending ??= performance.now()
    sent++
    conn.write(pointer(sent % 2 ? width >> 2 : width >> 1, sent % 2 ? height >> 2 : height >> 1))
  }, inputEveryMs)

  try {
    // The first update answers the full request; the pull loop then keeps `inflight` incremental ones out.
    for (let i = 1; i < inflight; i++) conn.write(request(true, width, height))
    while (performance.now() < end) {
      const type = (await reader.take(1)).readUInt8(0)

      if (type !== 0) throw new Error(`unexpected server message ${String(type)}`)
      const update = await readUpdate(reader, bytesPerPixel)
      const now = performance.now()

      conn.write(request(true, width, height))
      if (update.rects === 0) continue
      arrivals.push(now)
      frameBytes += update.bytes
      if (pending !== null) {
        inputToFrame.push(now - pending)
        pending = null
      }
    }
  } catch (error) {
    // The clock ending the run closes the socket under a read that was still waiting on a quiet screen.
    if (performance.now() < end) throw error
  } finally {
    clearInterval(nextInput)
    clearTimeout(stop)
    conn.destroy()
  }
  const gaps = arrivals.slice(1).map((at, i) => at - arrivals[i])

  return {
    width,
    height,
    inflight,
    seconds,
    frames: arrivals.length,
    fps: Number((arrivals.length / seconds).toFixed(1)),
    frameGapMs: summary(gaps),
    bytesPerFrame: arrivals.length ? Math.round(frameBytes / arrivals.length) : null,
    inputToFrameMs: summary(inputToFrame),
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
    seconds: Number(option('seconds', 10)),
    inflight: Number(option('inflight', 1)),
    inputEveryMs: Number(option('input-every-ms', 500)),
    encodings: option('encodings', 'zrle,raw,h264').split(','),
  })

  console.log(JSON.stringify(result))
}
