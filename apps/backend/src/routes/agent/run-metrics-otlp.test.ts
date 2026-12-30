// run-metrics.test.ts swaps the metrics registry for a fake, so it proves the
// call sites but never that the four `agent.run.*` instruments leave the
// process. This drives a completed turn and a stopped turn through the real
// lifecycle hooks in a child process with OTEL_ENABLED, exports over OTLP HTTP
// to an in-process collector, and reads the series back out of the payload.
import http from 'node:http'
import { gunzipSync } from 'node:zlib'

import { afterAll, expect, test } from 'bun:test'

import type { AddressInfo } from 'node:net'

type OtlpAttr = { key: string; value: { boolValue?: boolean; stringValue?: string } }
type OtlpPoint = { attributes?: OtlpAttr[]; asDouble?: number; count?: number; sum?: number }
type OtlpMetric = {
  name: string
  unit?: string
  sum?: { dataPoints?: OtlpPoint[] }
  histogram?: { dataPoints?: OtlpPoint[] }
}

const AGENT_RUN_METRICS = new Set([
  'agent.run.active',
  'agent.run.duration',
  'agent.run.phase.duration',
  'agent.run.outcomes',
])
// A dashboard that groups by one of these would blow up cardinality.
const FORBIDDEN_ATTRS = ['user_id', 'team_id', 'session_id', 'stream_id', 'request_id']

const servers: http.Server[] = []

function listen(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler)

  servers.push(server)

  return new Promise((resolve) =>
    server.listen(0, () => resolve((server.address() as AddressInfo).port)),
  )
}

afterAll(() => {
  for (const server of servers) server.close()
})

function pointsOf(metric: OtlpMetric | undefined): OtlpPoint[] {
  return (metric?.sum ?? metric?.histogram)?.dataPoints ?? []
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => a.localeCompare(b))
}

function attrsOf(point: OtlpPoint): Record<string, string | boolean | undefined> {
  return Object.fromEntries(
    (point.attributes ?? []).map((a) => [a.key, a.value.stringValue ?? a.value.boolValue]),
  )
}

function outcomes(metrics: OtlpMetric[]): string[] {
  const outcomesMetric = metrics.find((m) => m.name === 'agent.run.outcomes')

  return pointsOf(outcomesMetric).flatMap((point) => {
    const outcome = attrsOf(point).outcome

    return typeof outcome === 'string' ? [outcome] : []
  })
}

// The child is one script rather than an import graph so the exporter is the
// only thing OTEL_* can affect: the collector then sees exactly the four
// instruments this run produced, not another suite's.
function lifecycleScript(): [string, string, string] {
  const moduleUrl = (name: string) => JSON.stringify(new URL(name, import.meta.url).href)
  const otelUrl = JSON.stringify(new URL('../../otel/index.ts', import.meta.url).href)

  return [
    process.execPath,
    '-e',
    `const { setupTelemetry } = await import(${otelUrl})
    const { shutdown } = await setupTelemetry()
    const registry = await import(${moduleUrl('run-registry.ts')})
    const frames = await import(${moduleUrl('run-frames.ts')})
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    // A turn that ends on its own: request-accepted then connecting-model.
    const completed = registry.createAgentRun('otel-user-1', 'otel-session-1', 'otel-stream-1')
    registry.registerAgentRun(completed)
    frames.appendAgentRunPhase(completed, 'request-accepted')
    await wait(150)
    frames.appendAgentRunPhase(completed, 'connecting-model')
    await wait(150)
    frames.appendAgentRunTurnComplete(completed)
    frames.appendAgentRunDone(completed)
    frames.finishAgentRun(completed)
    // A turn the user stopped mid-answer: Stop aborts and closes with a turn-complete frame.
    const stopped = registry.createAgentRun('otel-user-2', 'otel-session-2', 'otel-stream-2')
    registry.registerAgentRun(stopped)
    frames.appendAgentRunPhase(stopped, 'connecting-model')
    await wait(120)
    stopped.abortController.abort()
    frames.appendAgentRunTurnComplete(stopped)
    frames.appendAgentRunDone(stopped)
    frames.finishAgentRun(stopped)
    // Exports are flushed by shutdown; the agent modules leave timers behind.
    await shutdown()
    process.exit(0)`,
  ]
}

async function exportedMetrics(): Promise<OtlpMetric[]> {
  const metrics: OtlpMetric[] = []
  const port = await listen((req, res) => {
    const chunks: Buffer[] = []

    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const text = (req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString()
      const body = JSON.parse(text) as {
        resourceMetrics?: {
          scopeMetrics?: { metrics?: OtlpMetric[] }[]
        }[]
      }

      for (const resource of body.resourceMetrics ?? []) {
        for (const scope of resource.scopeMetrics ?? []) metrics.push(...(scope.metrics ?? []))
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
  })
  const [command, flag, script] = lifecycleScript()
  const child = Bun.spawn([command, flag, script], {
    env: {
      ...process.env,
      OTEL_ENABLED: 'true',
      OTEL_TRACES_ENABLED: 'false',
      OTEL_LOGS_ENABLED: 'false',
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`,
      OTEL_SERVICE_NAME: 'agent-run-metrics-otlp-test',
    },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  const timer = setTimeout(() => child.kill(), 25_000)

  expect(await child.exited.finally(() => clearTimeout(timer))).toBe(0)

  return metrics.filter((m) => AGENT_RUN_METRICS.has(m.name))
}

test('the four agent.run.* instruments reach an OTLP collector for a completed and a stopped turn', async () => {
  const metrics = await exportedMetrics()
  const byName = new Map(metrics.map((m) => [m.name, m]))

  expect(sorted(byName.keys())).toEqual(sorted(AGENT_RUN_METRICS))
  expect(byName.get('agent.run.active')?.unit).toBe('{run}')
  expect(byName.get('agent.run.duration')?.unit).toBe('s')
  expect(byName.get('agent.run.phase.duration')?.unit).toBe('s')
  expect(byName.get('agent.run.outcomes')?.unit).toBe('{run}')

  // Both turns ended, so the up-down counter's cumulative total is back at 0.
  const activePoints = pointsOf(byName.get('agent.run.active'))
  const active = activePoints.map((p) => p.asDouble)

  expect(active).toEqual([0])
  for (const point of activePoints) expect(attrsOf(point)).toEqual({ runtime_owned: false })

  for (const point of pointsOf(byName.get('agent.run.outcomes'))) {
    const attrs = attrsOf(point)

    expect(attrs.runtime_owned).toBe(false)
    expect(attrs.wake_source).toBe('user')
  }

  // The stopped turn is aborted even though Stop closes it with a turn-complete frame.
  expect(sorted(outcomes(metrics))).toEqual(['aborted', 'completed'])

  for (const metric of metrics) {
    for (const point of pointsOf(metric)) {
      for (const key of FORBIDDEN_ATTRS) expect(attrsOf(point)).not.toHaveProperty(key)
    }
  }

  const durations = pointsOf(byName.get('agent.run.duration'))

  expect(durations).toHaveLength(2)
  for (const point of durations) {
    expect(attrsOf(point).runtime_owned).toBe(false)
    expect(attrsOf(point).wake_source).toBe('user')
    // Seconds, not milliseconds: a 150ms turn must not export as 150.
    expect(point.sum).toBeGreaterThan(0.1)
    expect(point.sum).toBeLessThan(30)
  }

  // `request-accepted` once, `connecting-model` for each turn.
  const phasePoints = pointsOf(byName.get('agent.run.phase.duration'))
  const phases = phasePoints.map((p) => [attrsOf(p).phase, p.count])

  expect(phases).toEqual([
    ['request-accepted', 1],
    ['connecting-model', 2],
  ])
  for (const point of phasePoints) expect(point.sum).toBeLessThan(30)
}, 30_000)
