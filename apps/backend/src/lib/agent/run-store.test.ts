import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { RUNTIME_HANDOFFS_KEY } from '@/lib/claude-code-preview/runtime-handoff-store'
import { useRedis } from '@/lib/test/doubles/redis'

import { sweepAbandonedAgentRuns } from './run-store/run-index'
import * as sessionReleasedModule from './session-released'

import type { real as realRedis } from '@/lib/test/doubles/redis'

// run-store pulls in tracing → config, which eagerly validates a couple of
// env vars. Provide throwaway values so importing the module under test doesn't
// require a real backend environment.
process.env.MONGODB_URI ??= 'mongodb://localhost:27017'

// Regression coverage: a Slack run whose stream failed to start
// (chat.startStream user_not_found) — or any run whose owning replica dies
// without releasing — left the `agentrun-active` busy-guard keys set. Because
// those keys carried the 2h stream-buffer TTL, the customer stayed blocked
// behind "busy rn" for hours. The fix bounds the busy-guard keys to a short,
// heartbeat-refreshed TTL so a stuck session self-heals.
//
// These tests drive the *real* run-store functions against an in-memory Redis
// with a logical clock, so they assert observable busy-guard behaviour (is the
// session still claimable?) rather than the literal TTL constants — which is why
// the same file reproduces the bug on the old code and passes on the new code.

type Entry =
  | { type: 'string'; value: string; expireAt: number | null }
  | { type: 'hash'; value: Map<string, string>; expireAt: number | null }
  | { type: 'stream'; value: string[][]; expireAt: number | null }

class FakeRedis {
  private store = new Map<string, Entry>()
  private sets = new Map<string, Set<string>>()
  private now = 0

  reset() {
    this.store.clear()
    this.sets.clear()
    this.now = 0
  }

  /** Advance the logical clock. Keys expire lazily on next access. */
  advance(ms: number) {
    this.now += ms
  }

  private live(key: string): Entry | undefined {
    const e = this.store.get(key)

    if (!e) return undefined
    if (e.expireAt !== null && e.expireAt <= this.now) {
      this.store.delete(key)

      return undefined
    }

    return e
  }

  private ttlToExpireAt(ttlSec: unknown): number {
    return this.now + Number(ttlSec) * 1000
  }

  set(key: string, value: string, ...opts: string[]): Promise<'OK' | null> {
    if (opts.includes('NX') && this.live(key)) return Promise.resolve(null)
    const exIdx = opts.indexOf('EX')
    const expireAt = exIdx >= 0 ? this.ttlToExpireAt(opts[exIdx + 1]) : null

    this.store.set(key, { type: 'string', value, expireAt })

    return Promise.resolve('OK')
  }

  get(key: string): Promise<string | null> {
    const e = this.live(key)

    return Promise.resolve(e && e.type === 'string' ? e.value : null)
  }

  exists(key: string): Promise<number> {
    return Promise.resolve(this.live(key) ? 1 : 0)
  }

  // Only what the mirror writes, no trimming.
  xadd(key: string, ...args: string[]): Promise<string> {
    let e = this.live(key)

    if (!e || e.type !== 'stream') {
      e = { type: 'stream', value: [], expireAt: null }
      this.store.set(key, e)
    }
    e.value.push(args.slice(args.indexOf('*') + 1))

    return Promise.resolve(`${String(e.value.length)}-0`)
  }

  xrange(
    key: string,
    start: string,
    _end: string,
    _count?: 'COUNT',
    count = Infinity,
  ): Promise<[string, string[]][]> {
    const e = this.live(key)

    if (!e || e.type !== 'stream') return Promise.resolve([])
    const from = Number(start.split('-')[0]) || 1

    return Promise.resolve(
      e.value
        .map((fields, i): [string, string[]] => [`${String(i + 1)}-0`, fields])
        .slice(from - 1, from - 1 + count),
    )
  }

  async xrevrange(key: string, end: string, start: string): Promise<[string, string[]][]> {
    return (await this.xrange(key, start, end)).reverse()
  }

  del(key: string): Promise<number> {
    const existed = Boolean(this.live(key))

    this.store.delete(key)

    return Promise.resolve(existed ? 1 : 0)
  }

  private hash(key: string): Map<string, string> {
    let e = this.live(key)

    if (!e || e.type !== 'hash') {
      e = { type: 'hash', value: new Map(), expireAt: null }
      this.store.set(key, e)
    }

    return e.value
  }

  hset(key: string, field: string, value: string): Promise<number> {
    this.hash(key).set(field, value)

    return Promise.resolve(1)
  }

  hsetnx(key: string, field: string, value: string): Promise<number> {
    const h = this.hash(key)

    if (h.has(field)) return Promise.resolve(0)
    h.set(field, value)

    return Promise.resolve(1)
  }

  hmget(key: string, ...fields: string[]): Promise<(string | null)[]> {
    const e = this.live(key)

    if (!e || e.type !== 'hash') return Promise.resolve(fields.map(() => null))

    return Promise.resolve(fields.map((f) => e.value.get(f) ?? null))
  }

  // Real semantics matter here: the busy-guard staleness check reads the hash's
  // remaining TTL, and distinguishes "no expiry" (-1) and "no key" (-2) from a
  // decayed one.
  pttl(key: string): Promise<number> {
    const e = this.live(key)

    if (!e) return Promise.resolve(-2)
    if (e.expireAt === null) return Promise.resolve(-1)

    return Promise.resolve(e.expireAt - this.now)
  }

  expire(key: string, ttlSec: number): Promise<number> {
    const e = this.live(key)

    if (!e) return Promise.resolve(0)
    e.expireAt = this.ttlToExpireAt(ttlSec)

    return Promise.resolve(1)
  }

  // Only the run-store Lua scripts reach here; branch on their shape rather
  // than interpreting Lua. They compare ownership before refreshing/deleting.
  smembers(key: string): Promise<string[]> {
    return Promise.resolve([...(this.sets.get(key) ?? [])])
  }

  sadd(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key) ?? this.sets.set(key, new Set()).get(key)!

    members.forEach((member) => set.add(member))

    return Promise.resolve(members.length)
  }

  srem(key: string, ...members: string[]): Promise<number> {
    return Promise.resolve(members.filter((member) => this.sets.get(key)?.delete(member)).length)
  }

  sscan(key: string): Promise<[string, string[]]> {
    return Promise.resolve(['0', [...(this.sets.get(key) ?? [])]])
  }

  eval(script: string, numKeys: number, ...args: string[]): Promise<number> {
    const keys = args.slice(0, numKeys)
    const argv = args.slice(numKeys)
    const key = keys[0]!
    // A guard deleted by a script leaves the index in the same script.
    const unindex = () => void this.srem(keys.at(-1)!, argv.at(-1)!)

    // The mirror's batch append.
    if (script.includes("redis.call('XADD'")) {
      const [batch, , , ...pairs] = argv

      if (Number(this.live(keys[1]!)?.value ?? 0) >= Number(batch)) return Promise.resolve(0)
      for (let i = 0; i < pairs.length; i += 2)
        void this.xadd(key, '*', 'f', pairs[i]!, 's', pairs[i + 1]!)
      this.store.set(keys[1]!, { type: 'string', value: String(batch), expireAt: null })

      return this.expire(key, Number(argv[2]))
    }

    if (script.startsWith("if redis.call('EXISTS'")) {
      return this.live(key) ? Promise.resolve(0) : this.srem(keys[1]!, argv[0]!)
    }

    // The run release: owner (if still ours), cancel key and guard, in one script.
    if (script.includes("redis.call('DEL', KEYS[2])")) {
      if (this.live(key)?.value === argv[0]) this.store.delete(key)
      this.store.delete(keys[1]!)
      const guard = this.live(keys[2]!)

      if (guard?.type !== 'hash' || guard.value.get('streamId') !== argv[1])
        return Promise.resolve(0)
      this.store.delete(keys[2]!)
      void this.srem(keys[3]!, argv[2]!)

      return Promise.resolve(1)
    }

    if (script.includes('HSETNX')) {
      const e = this.live(key)
      const ttl = e?.expireAt == null ? -1 : e.expireAt - this.now

      if (
        !e ||
        e.type !== 'hash' ||
        e.value.get('streamId') !== argv[0] ||
        this.live(keys[1]!) ||
        ttl < 0 ||
        ttl > Number(argv[1])
      )
        return Promise.resolve(0)
      const team = e.value.get('teamId')

      if (team) {
        void this.hsetnx(
          keys[2]!,
          `${team}:${argv[3]}`,
          JSON.stringify({
            teamId: team,
            conversationId: argv[3],
            ownerUserId: argv[2],
            actorUserId: e.value.get('actorUserId') ?? argv[2],
            locale: 'en-US',
            at: Number(argv[4]),
            abandonedStreamId: argv[0],
          }),
        )
      }
      this.store.delete(key)
      unindex()

      return Promise.resolve(1)
    }
    if (script.includes('HGET')) {
      const e = this.live(key)

      if (e && e.type === 'hash' && e.value.get(argv[0]!) === argv[1]) {
        this.store.delete(key)
        unindex()

        return Promise.resolve(1)
      }

      return Promise.resolve(0)
    }
    const e = this.live(key)

    if (e && e.type === 'string' && e.value === argv[0]) {
      if (script.includes('EXPIRE')) {
        e.expireAt = this.ttlToExpireAt(argv[1])

        return Promise.resolve(1)
      }
      this.store.delete(key)

      return Promise.resolve(1)
    }

    return Promise.resolve(0)
  }

  pipeline() {
    const ops: [string, unknown[]][] = []
    const rec: Record<string, (...a: unknown[]) => unknown> = {}

    for (const method of [
      'set',
      'hset',
      'hsetnx',
      'expire',
      'del',
      'xadd',
      'exists',
      'sadd',
      'hmget',
      'smembers',
    ]) {
      rec[method] = (...a: unknown[]) => {
        ops.push([method, a])

        return rec
      }
    }
    // ioredis writes a pipeline's commands in order when it is executed, so a
    // command issued after `exec()` lands after all of them.
    rec.exec = async () => {
      const pending = ops.map(([method, a]) => (this as any)[method](...a) as Promise<unknown>)

      return (await Promise.all(pending)).map((result): [null, unknown] => [null, result])
    }

    return rec
  }

  multi() {
    return this.pipeline()
  }
}

const redis = new FakeRedis()

// `replicaId` stays real: it is a value export the registry cannot intercept,
// and a process-lifetime constant is all the ownership comparisons need.
useRedis({
  redisEnabled: () => true,
  getRedis: () => redis,
  withRedis: async (op) =>
    op(redis as unknown as Parameters<Parameters<typeof realRedis.withRedis>[0]>[0]),
})

const {
  expireAgentRunMirror,
  flushGuardWrites,
  mirrorAgentRunFrame,
  getActiveAgentRunForSession,
  getActiveAgentRunsForSessions,
  readAgentRunFrames,
  readAgentRunFramesAfter,
  requestAgentRunCancellation,
  reserveActiveAgentRunForSession,
  startAgentRunOwnership,
  streamAgentRunFromRedis,
} = await import('./run-store')

const USER = 'u1'
const SESSION = 's1'
const STREAM = 'stream1'
// The owner lease the run-store writes for this run. Spelled out so a test can
// simulate the one failure the staleness check must NOT act on: a Redis failover
// that loses the lease while the run is still alive.
const OWNER_KEY = `atlas:agentrun:${USER}:${STREAM}:owner`

// Let the fire-and-forget heartbeat pipeline (void write().catch(...)) drain.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** True when the busy guard would reject a new turn for this session: the
 *  active-run hash is present, or the reservation cannot be re-acquired. */
async function sessionIsBusy(): Promise<boolean> {
  if ((await getActiveAgentRunForSession(USER, SESSION)) !== null) return true
  // Hash is gone — check the reservation by probing it with NX. A success means
  // the lock was free, so undo the probe immediately.
  const probe = await reserveActiveAgentRunForSession(USER, SESSION, 'probe-token')

  if (probe === null) return true
  void probe()
  await flush()

  return false
}

/** Claim the session busy guard exactly the way a Slack turn does: reserve the
 *  session, then start ownership (which writes the active-run hash + heartbeat).
 *  Returns a combined release matching the Slack handler's finally block. */
async function claimSession(): Promise<() => void> {
  const releaseReservation = await reserveActiveAgentRunForSession(USER, SESSION, 'run-token')

  expect(releaseReservation).not.toBeNull()
  const releaseOwnership = startAgentRunOwnership(USER, SESSION, STREAM)

  await flush() // first heartbeat write() lands the active-run hash

  return () => {
    releaseOwnership()
    void releaseReservation?.()
  }
}

const spies: { mockRestore: () => void }[] = []

beforeEach(() => {
  redis.reset()
})

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})

describe('distributed agent run cancellation', () => {
  test('does not claim to forward when no replica owns the stream', async () => {
    expect(await requestAgentRunCancellation(USER, STREAM)).toBe(false)
  })

  test('a cancellation request reaches the replica that owns the run', async () => {
    let cancelled = false
    const releaseOwnership = startAgentRunOwnership(USER, SESSION, STREAM, {
      onCancellationRequested: () => {
        cancelled = true
      },
      heartbeatMs: 1,
    })

    try {
      await flush()
      expect(await requestAgentRunCancellation(USER, STREAM)).toBe(true)
      await Bun.sleep(5)
      expect(cancelled).toBe(true)
    } finally {
      releaseOwnership()
    }
  })
})

describe('agent run busy-guard lifecycle (issue #338)', () => {
  test('a live claim keeps its reservation past the initial TTL', async () => {
    const releaseReservation = await reserveActiveAgentRunForSession(
      USER,
      SESSION,
      'long-turn-token',
      { heartbeatMs: 1 },
    )

    expect(releaseReservation).not.toBeNull()

    try {
      // Model a turn that runs longer than the 15s reservation TTL. Give the
      // renewal timer a chance to refresh after each logical-clock step.
      for (let elapsed = 0; elapsed < 20_000; elapsed += 5_000) {
        redis.advance(5_000)
        await Bun.sleep(3)
      }

      expect(await reserveActiveAgentRunForSession(USER, SESSION, 'overlap-token')).toBeNull()
    } finally {
      void releaseReservation?.()
      await flush()
    }

    const nextTurn = await reserveActiveAgentRunForSession(USER, SESSION, 'next-turn-token')

    expect(nextTurn).not.toBeNull()
    void nextTurn?.()
  })

  test('a fresh claim marks the session busy', async () => {
    const releaseOwnership = await claimSession()

    try {
      expect(await sessionIsBusy()).toBe(true)
    } finally {
      releaseOwnership()
    }
  })

  test('a runtime-started turn is visible but never takes the guard from a backend turn', async () => {
    const releaseAutonomous = startAgentRunOwnership(USER, SESSION, 'autonomous', {
      runtimeOwned: true,
    })

    await flush()
    expect(await getActiveAgentRunForSession(USER, SESSION)).toMatchObject({
      streamId: 'autonomous',
      runtimeOwned: true,
    })

    const releaseTurn = await claimSession()

    try {
      // The autonomous heartbeat keeps running; it must not write itself back.
      const again = startAgentRunOwnership(USER, SESSION, 'autonomous', { runtimeOwned: true })

      await flush()
      again()
      expect(await getActiveAgentRunForSession(USER, SESSION)).toMatchObject({
        streamId: STREAM,
        runtimeOwned: false,
      })
    } finally {
      releaseTurn()
      releaseAutonomous()
      await flush()
    }
  })

  test('many sessions are read in one pipeline, without a read per live one', async () => {
    const release = await claimSession()
    const hmget = redis.hmget.bind(redis)
    const fullReads: string[] = []

    redis.hmget = (key: string, ...fields: string[]) => {
      fullReads.push(key)

      return hmget(key, ...fields)
    }
    try {
      const runs = await getActiveAgentRunsForSessions([
        { userId: USER, sessionId: 'quiet' },
        { userId: USER, sessionId: SESSION },
        { userId: 'u2', sessionId: SESSION },
      ])

      expect(runs.map((run) => run?.streamId ?? null)).toEqual([null, STREAM, null])
      expect(fullReads).toEqual([
        `atlas:agentrun-active:${USER}:quiet`,
        `atlas:agentrun-active:${USER}:${SESSION}`,
        `atlas:agentrun-active:u2:${SESSION}`,
      ])
    } finally {
      redis.hmget = hmget
      release()
      await flush()
    }
  })

  test('a clean finish releases the guard immediately', async () => {
    const releaseOwnership = await claimSession()

    releaseOwnership()
    await flush()
    // The reservation is released by the Slack handler's finally; model that by
    // re-claiming — the run-store release above already dropped the hash.
    const active = await getActiveAgentRunForSession(USER, SESSION)

    expect(active).toBeNull()
  })

  test(
    'REPRODUCTION: a run that dies without releasing must self-heal within the failsafe window, ' +
      'not stay locked for the 2h stream-buffer TTL',
    async () => {
      // Claim the guard, then simulate the incident: the Slack stream failed and
      // the owning replica went away without running its release (crash / lost
      // pod / missed finally). We never call releaseOwnership during the window,
      // and because the clock is logical the real heartbeat interval never fires
      // — so the guard keys keep the TTL from their initial write.
      const releaseOwnership = await claimSession()

      try {
        // Owner lease is still live, so the guard correctly holds and a
        // concurrent message is rejected.
        redis.advance(10_000) // 10s
        expect(await sessionIsBusy()).toBe(true)

        // Past the owner lease and the reservation, far short of the 2h (7200s)
        // stream TTL and of the 90s hash failsafe. The lease is gone and the
        // hash's TTL has visibly decayed, so the guard is swept on read and the
        // session is claimable again — a Slack thread recovers in ~20s instead
        // of waiting out the failsafe.
        redis.advance(15_000) // now 25s total
        expect(await getActiveAgentRunForSession(USER, SESSION)).toBeNull()
        expect(await sessionIsBusy()).toBe(false)
        const reclaim = await reserveActiveAgentRunForSession(USER, SESSION, 'next-turn-token')

        expect(reclaim).not.toBeNull()
        void reclaim?.()
      } finally {
        // The crash window is over — the assertions above already ran, so this
        // only clears the real setInterval startAgentRunOwnership scheduled, and
        // must run even if an assertion threw. It does not undermine the
        // simulation (a no-op DEL on already-expired keys).
        releaseOwnership()
      }
    },
  )

  test('a lost owner lease alone does not sweep a live run (Sentinel failover safety)', async () => {
    const releaseOwnership = await claimSession()

    try {
      // A failover that loses the recently-written lease but keeps the hash: the
      // hash TTL is still fresh, which proves the heartbeat was running, so the
      // guard must hold. Sweeping here would let a second turn start on a
      // session that is still streaming.
      await redis.del(OWNER_KEY)
      expect(await getActiveAgentRunForSession(USER, SESSION)).not.toBeNull()
      expect(await sessionIsBusy()).toBe(true)
    } finally {
      releaseOwnership()
    }
  })

  test('shutdown can flush the release that a terminating replica issued', async () => {
    // The release is fire-and-forget: on SIGTERM the process would close Redis and
    // exit before the DEL landed, stranding the guard. flushGuardWrites is what
    // shutdown awaits so the session is free the moment the pod goes away.
    const releaseOwnership = await claimSession()

    releaseOwnership()
    // Counts releases that actually landed, so the return value can be trusted as
    // "the guard is gone" rather than merely "a write was issued". Both the
    // ownership hash and the independently-renewed reservation are released.
    expect(await flushGuardWrites(1_000)).toBe(2)
    expect(await getActiveAgentRunForSession(USER, SESSION)).toBeNull()
  })

  test('flushing with nothing in flight is a no-op', async () => {
    expect(await flushGuardWrites(1_000)).toBe(0)
  })
})

describe('agent run release signalling', () => {
  test('a failed Redis release does not signal the queue and schedules a retry', async () => {
    const released = spyOn(sessionReleasedModule, 'sessionReleased').mockImplementation(() => {})
    const retried = spyOn(sessionReleasedModule, 'retryQueuedTurn').mockImplementation(() => {})
    const evalScript = redis.eval.bind(redis)

    spies.push(released, retried)
    redis.eval = (script: string, numKeys: number, ...args: string[]) => {
      if (args[0] === OWNER_KEY) return Promise.reject(new Error('redis unavailable'))

      return evalScript(script, numKeys, ...args)
    }

    try {
      const release = startAgentRunOwnership(USER, SESSION, STREAM)

      await flush()
      release()
      await flush()

      expect(released).not.toHaveBeenCalled()
      expect(retried).toHaveBeenCalledTimes(1)
      expect(retried).toHaveBeenCalledWith(USER, SESSION)
    } finally {
      redis.eval = evalScript
    }
  })

  test('a successful release signals the queue without a retry', async () => {
    const released = spyOn(sessionReleasedModule, 'sessionReleased').mockImplementation(() => {})
    const retried = spyOn(sessionReleasedModule, 'retryQueuedTurn').mockImplementation(() => {})

    spies.push(released, retried)
    const release = startAgentRunOwnership(USER, SESSION, STREAM)

    await flush()
    release()
    await flush()

    expect(released).toHaveBeenCalledWith(USER, SESSION)
    expect(retried).not.toHaveBeenCalled()
  })
})

// Coverage for the orphan-resume fast-fail: a client that reconnects with
// resume(resumeFrom=0) after its original POST died in transit points at a run
// that was never registered anywhere — no Redis stream, no owner lease. The
// resume must fail within the short orphan window (~3s) instead of pinning the
// client on a silent SSE stream for the full 30s attach grace. When an owner
// lease IS present the full grace must still apply (live replica handoffs).
describe('redis resume orphan fast-fail', () => {
  test('a resume for a never-registered run fails fast instead of riding the 30s grace', async () => {
    const startedAt = Date.now()
    const res = await streamAgentRunFromRedis(USER, SESSION, 'ghost-stream', 0)

    expect(res).not.toBeNull()
    const body = await res!.text()
    const elapsed = Date.now() - startedAt

    expect(body).toContain('stream_unresumable')
    expect(body).toContain('stream_never_registered')
    expect(body).toContain('atlas-stream-done')
    expect(elapsed).toBeLessThan(10_000)
  }, 15_000)

  test('an owner lease keeps the full attach grace (no orphan fast-fail)', async () => {
    await redis.set(`atlas:agentrun:${USER}:handoff-stream:owner`, 'other-replica', 'EX', '60')
    const res = await streamAgentRunFromRedis(USER, SESSION, 'handoff-stream', 0)

    expect(res).not.toBeNull()
    const reader = res!.body!.getReader()
    const decoder = new TextDecoder()
    let received = ''
    const drain = (async () => {
      while (true) {
        const { value, done } = await reader.read()

        if (done) break
        if (value) received += decoder.decode(value, { stream: true })
      }
    })()

    // Well past the orphan window (6 probes x 500ms) but short of the grace.
    await new Promise((resolve) => setTimeout(resolve, 4_500))
    expect(received).not.toContain('stream_unresumable')
    await reader.cancel()
    await drain.catch(() => {})
  }, 15_000)
})

const frame = (payload: object) => `data: ${JSON.stringify(payload)}\n\n`
const replay = async (streamId: string, from: number) =>
  (await streamAgentRunFromRedis(USER, SESSION, streamId, from))!.text()

describe('run stream buffer', () => {
  const image = 'A'.repeat(200_000)
  const frames = [
    frame({ type: 'text-delta', id: 't', delta: 'looking at the screenshots' }),
    frame({ type: 'tool-output-available', toolCallId: 'read-1', output: image }),
    frame({ type: 'tool-output-available', toolCallId: 'ask-1', output: { requestId: 'r1' } }),
    frame({ type: 'atlas-stream-done' }),
  ]

  test('a finished run still replays to a reconnecting client, then leaves Redis', async () => {
    for (const f of frames) mirrorAgentRunFrame(USER, SESSION, 'finished', f)
    expireAgentRunMirror(USER, 'finished')
    await flush()

    const full = await replay('finished', 0)

    expect(full).toContain('looking at the screenshots')
    expect(full).toContain('"requestId":"r1"')
    expect(full).toContain('atlas-stream-done')
    // The oversized output is left out but its frame, and the card it closes, is not.
    expect(full).toContain('"toolCallId":"read-1","output":{"omitted":true')
    expect(full).not.toContain('A'.repeat(1_000))

    const tail = await replay('finished', 2)

    expect(tail).not.toContain('looking at the screenshots')
    expect(tail).toContain('"requestId":"r1"')
    expect(tail).toContain('atlas-stream-done')

    redis.advance(5 * 60 * 1000 + 1)
    expect(await redis.exists('atlas:agentrun:u1:finished')).toBe(0)
  }, 15_000)

  test('a live run keeps its buffer for the full attach window', async () => {
    mirrorAgentRunFrame(USER, SESSION, 'live', frames[0]!)
    await flush()
    redis.advance(5 * 60 * 1000 + 1)

    expect(await redis.exists('atlas:agentrun:u1:live')).toBe(1)
  })
})

describe('run stream replay', () => {
  const reply = [
    frame({ type: 'text-delta', id: 't', delta: 'a reply in the first chat' }),
    frame({ type: 'atlas-stream-done' }),
  ]

  test('holds only the frames of the conversation that asks', async () => {
    for (const f of reply) mirrorAgentRunFrame(USER, 'first-chat', 'one-stream', f)
    await flush()

    const own = await streamAgentRunFromRedis(USER, 'first-chat', 'one-stream', 0)
    const other = await streamAgentRunFromRedis(USER, 'second-chat', 'one-stream', 0)
    const seen = await other!.text()

    expect(await own!.text()).toContain('a reply in the first chat')
    expect(seen).not.toContain('a reply in the first chat')
    expect(seen).toContain('stream_unresumable')
  }, 15_000)

  test('the other readers of the buffer hold to it too', async () => {
    for (const f of reply) mirrorAgentRunFrame(USER, 'first-chat', 'shared-stream', f)
    await flush()

    expect(
      (await readAgentRunFramesAfter(USER, 'first-chat', 'shared-stream', '-', 9))?.length,
    ).toBe(2)
    expect(
      (await readAgentRunFramesAfter(USER, 'second-chat', 'shared-stream', '-', 9))?.map(
        (entry) => entry.frame,
      ),
    ).toEqual(['', ''])
    expect((await readAgentRunFrames(USER, 'first-chat', 'shared-stream', 9))?.frames.length).toBe(
      2,
    )
    expect((await readAgentRunFrames(USER, 'second-chat', 'shared-stream', 9))?.frames).toEqual([])
  })

  test('a page of skipped entries still moves the reader on', async () => {
    for (const f of reply) mirrorAgentRunFrame(USER, 'first-chat', 'paged-stream', f)
    await flush()
    mirrorAgentRunFrame(USER, 'second-chat', 'paged-stream', reply[0]!)
    await flush()
    const seen: string[] = []
    let after = '-'

    // Read one entry at a time, resuming from the last one, as the events tool does.
    for (let page = 0; page < 3; page++) {
      const entries = (await readAgentRunFramesAfter(
        USER,
        'second-chat',
        'paged-stream',
        after,
        1,
      ))!

      seen.push(...entries.map((entry) => entry.frame).filter(Boolean))
      after = entries.at(-1)?.id ?? after
    }

    expect(seen).toEqual([reply[0]!])
  })

  test('still replays a buffer written without a conversation', async () => {
    for (const f of reply) await redis.xadd('atlas:agentrun:u1:unlabelled', '*', 'f', f)

    const response = await streamAgentRunFromRedis(USER, SESSION, 'unlabelled', 0)

    expect(await response!.text()).toContain('a reply in the first chat')
  })
})

describe('crashed replica recovery', () => {
  test('queues the original actor once without a connected desktop; live owners are left alone', async () => {
    const release = startAgentRunOwnership(USER, SESSION, STREAM, {
      teamId: 'team',
      actorUserId: 'actor',
      heartbeatMs: 1_000_000,
    })

    try {
      await flush()
      await sweepAbandonedAgentRuns()
      expect(await redis.hmget(RUNTIME_HANDOFFS_KEY, `team:${SESSION}`)).toEqual([null])
      // Model a dead process by moving Redis time beyond both lease/grace,
      // without firing this process's heartbeat.
      redis.advance(25_000)
      await Promise.all([sweepAbandonedAgentRuns(), sweepAbandonedAgentRuns()])
      const [raw] = await redis.hmget(RUNTIME_HANDOFFS_KEY, `team:${SESSION}`)

      expect(JSON.parse(raw!)).toMatchObject({
        teamId: 'team',
        conversationId: SESSION,
        ownerUserId: USER,
        actorUserId: 'actor',
        abandonedStreamId: STREAM,
      })
      expect(await redis.hmget(`atlas:agentrun-active:${USER}:${SESSION}`, 'streamId')).toEqual([
        null,
      ])
      await sweepAbandonedAgentRuns()
      expect(await redis.hmget(RUNTIME_HANDOFFS_KEY, `team:${SESSION}`)).toEqual([raw ?? null])
    } finally {
      release()
      await flush()
    }
  })

  test('a completed turn is never queued for recovery', async () => {
    const release = startAgentRunOwnership(USER, SESSION, STREAM, { teamId: 'team' })

    await flush()
    release()
    await flush()
    redis.advance(25_000)
    await sweepAbandonedAgentRuns()
    expect(await redis.hmget(RUNTIME_HANDOFFS_KEY, `team:${SESSION}`)).toEqual([null])
  })
})
