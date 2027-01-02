import { afterEach, expect, test } from 'bun:test'

import { serving, startEventLoopStallLog, trackInFlight } from './event-loop-stall'

type Line = { event: string; properties: Record<string, unknown> }

let stop: (() => void) | undefined

afterEach(() => stop?.())

const block = (ms: number) => {
  const end = performance.now() + ms

  while (performance.now() < end);
}
// Spins until the process has used this much CPU, however long that takes on a shared core.
const burnCpu = (ms: number) => {
  const start = process.cpuUsage()
  let used = 0

  while (used < ms * 1000) {
    const { user, system } = process.cpuUsage(start)

    used = user + system
  }
}
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('a stall names its length and the requests in flight during it', async () => {
  const lines: Line[] = []

  stop = startEventLoopStallLog((_level, event, properties) => {
    lines.push({ event, properties: properties ?? {} })
  })
  const done = trackInFlight('POST', '/teams/t-1/agent/chat')

  await tick(150)
  burnCpu(700)
  await tick(150)
  done()

  expect(lines).toHaveLength(1)
  expect(lines[0]?.event).toBe('backend.event_loop.stalled')
  expect(lines[0]?.properties.stall_ms).toBeGreaterThanOrEqual(500)
  expect(lines[0]?.properties.in_flight_count).toBe(1)
  expect(String(lines[0]?.properties.in_flight)).toContain('POST /teams/t-1/agent/chat')
  expect(lines[0]?.properties.heap_used_mb).toBeGreaterThan(0)
  expect(lines[0]?.properties.cpu_ms).toBeGreaterThanOrEqual(690)
})

test('a stall names the function that blocked the loop', async () => {
  const lines: Line[] = []

  stop = startEventLoopStallLog((_level, event, properties) => {
    lines.push({ event, properties: properties ?? {} })
  })
  await tick(150)
  block(700)
  await tick(150)

  expect(lines[0]?.properties.sample_count).toBeGreaterThan(0)
  expect((lines[0]?.properties.stacks as string[])[0]).toMatch(
    /^\d+x .*block \(.*event-loop-stall\.test\.ts:\d+\)/,
  )
})

test('a stall spent off the CPU logs little CPU time', async () => {
  const lines: Line[] = []

  stop = startEventLoopStallLog((_level, event, properties) => {
    lines.push({ event, properties: properties ?? {} })
  })
  await tick(150)
  Bun.sleepSync(700)
  await tick(150)

  expect(lines[0]?.properties.stall_ms).toBeGreaterThanOrEqual(500)
  expect(lines[0]?.properties.cpu_ms).toBeLessThan(350)
})

test('short delays are not logged, and stalls are logged at most once per 10 s', async () => {
  const lines: Line[] = []

  stop = startEventLoopStallLog((_level, event, properties) => {
    lines.push({ event, properties: properties ?? {} })
  })
  await tick(150)
  block(200)
  await tick(150)
  expect(lines).toHaveLength(0)

  block(700)
  await tick(150)
  block(700)
  await tick(150)
  expect(lines).toHaveLength(1)
})

test('a finished request is no longer in flight', async () => {
  const lines: Line[] = []

  stop = startEventLoopStallLog((_level, event, properties) => {
    lines.push({ event, properties: properties ?? {} })
  })
  trackInFlight('GET', '/health')()
  await tick(150)
  block(700)
  await tick(150)

  expect(lines[0]?.properties.in_flight_count).toBe(0)
})

test('a stall during a background job names the job', async () => {
  const lines: Line[] = []

  stop = startEventLoopStallLog((_level, event, properties) => {
    lines.push({ event, properties: properties ?? {} })
  })
  await serving('job', 'run-trigger', async () => {
    await tick(150)
    block(700)
    await tick(150)
  })

  expect(String(lines[0]?.properties.in_flight)).toContain('job run-trigger')
})
