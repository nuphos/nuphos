import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { trace } from '@opentelemetry/api'

import { agentTracer } from './shared'
import { startTraceSpan } from './spans'
import { traced } from './traced'

const saved = { enabled: config.otel.enabled, traces: config.otel.traces.enabled }
let started: { name: string; parent?: string }[] = []
const startSpan = spyOn(agentTracer, 'startSpan').mockImplementation((name, _options, context) => {
  started.push({ name, parent: context && trace.getSpanContext(context)?.spanId })

  return trace.wrapSpanContext({
    traceId: 'a'.repeat(32),
    spanId: name.padEnd(16, '0'),
    traceFlags: 1,
  })
})

beforeEach(() => {
  started = []
  Object.assign(config.otel, { enabled: true })
  Object.assign(config.otel.traces, { enabled: true })
})

afterEach(() => {
  Object.assign(config.otel, { enabled: saved.enabled })
  Object.assign(config.otel.traces, { enabled: saved.traces })
})

afterAll(() => {
  startSpan.mockRestore()
})

test('an exported span is the OTel parent of the span that names it', async () => {
  const turn = startTraceSpan({ name: 'turn' })
  const other = startTraceSpan({ name: 'other' })
  const parent = await turn.export()

  expect(await turn.export()).toBe(parent)
  expect(await other.export()).not.toBe(parent)
  startTraceSpan({ name: 'tool', parent }).end()
  turn.end()

  expect(started.at(-1)).toEqual({ name: 'tool', parent: 'turn'.padEnd(16, '0') })
})

test('an unknown parent handle starts a root span', () => {
  startTraceSpan({ name: 'tool', parent: 'mongo:from-an-older-version' }).end()

  expect(started).toEqual([{ name: 'tool', parent: undefined }])
})

test('with OTel off, spans still work and start nothing', async () => {
  Object.assign(config.otel, { enabled: false })
  const span = startTraceSpan({ name: 'turn', input: { text: 'hi' } })
  const parent = await span.export()

  span.log({ output: 'done', error: new Error('failed') })
  span.event('turn.finished', { ok: true })
  span.end()
  expect(parent).not.toBe('')
  expect(await traced({ name: 'child', parent }, async () => 'result')).toBe('result')
  await expect(
    traced({ name: 'child', parent }, async () => {
      throw new Error('kept')
    }),
  ).rejects.toThrow('kept')
  expect(started).toEqual([])
})
