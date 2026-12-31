// Reads exact byte counts from a socket through an emulated link: each byte arrives `oneWayMs`
// late and, with `bitsPerSecond`, bytes leave one after another at that rate.
export class Reader {
  chunks = []
  size = 0
  waiting = null
  closed = false
  /** When the link has sent everything given to it so far. */
  busyUntil = 0
  /** Where each delivered chunk ends in the stream, and when the host wrote it. */
  written = []
  taken = 0
  delivered = 0

  constructor(socket, { oneWayMs = 0, bitsPerSecond = 0 } = {}) {
    const deliver = (chunk, writtenAt) => {
      this.delivered += chunk.length
      this.written.push({ end: this.delivered, at: writtenAt })
      this.chunks.push(chunk)
      this.size += chunk.length
      this.waiting?.()
    }

    // One queue in order and one timer for its head, so bytes never overtake each other.
    const queue = []
    let timer = null
    const due = () => {
      timer = null
      while (queue.length && queue[0].at <= performance.now()) {
        const { chunk, writtenAt } = queue.shift()

        deliver(chunk, writtenAt)
      }
      if (queue.length) timer = setTimeout(due, queue[0].at - performance.now())
    }

    socket.on('data', (chunk) => {
      const now = performance.now()

      if (!oneWayMs && !bitsPerSecond) return deliver(chunk, now)
      this.busyUntil =
        Math.max(now, this.busyUntil) + (bitsPerSecond ? (chunk.length * 8000) / bitsPerSecond : 0)
      queue.push({ chunk, writtenAt: now, at: this.busyUntil + oneWayMs })
      timer ??= setTimeout(due, queue[0].at - now)
    })
    socket.on('close', () => {
      const close = () => {
        this.closed = true
        this.waiting?.()
      }

      setTimeout(close, Math.max(this.busyUntil - performance.now(), 0) + oneWayMs)
    })
  }

  /** When the host wrote the last byte taken. */
  writtenAt() {
    while (this.written.length > 1 && this.written[0].end < this.taken) this.written.shift()

    return this.written[0]?.at ?? performance.now()
  }

  async take(count) {
    while (this.size < count) {
      if (this.closed) throw new Error('connection closed')
      await new Promise((resolve) => {
        this.waiting = resolve
      })
    }
    const all = Buffer.concat(this.chunks)

    this.chunks = [all.subarray(count)]
    this.size = all.length - count
    this.taken += count

    return all.subarray(0, count)
  }
}
