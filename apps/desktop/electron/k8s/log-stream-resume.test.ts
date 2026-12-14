import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock, test } from 'node:test'

import type { WorkloadLogEvent } from './log-stream.ts'
import type * as k8s from '@kubernetes/client-node'
import type { Writable } from 'node:stream'
import type { WebContents } from 'electron'

// One Deployment with one Pod and one container; every follow is recorded so
// the test can feed it lines and end it the way a dropped connection would.
type Follow = {
  options: k8s.LogOptions
  sink: Writable
  onEnd: (error?: Error) => void
  ctrl: AbortController
}
const follows: Follow[] = []
// The real module under another URL, so the mock can keep its other exports.
const realUrl = new URL('follow-log.ts?real', import.meta.url).href
const real = (await import(realUrl)) as typeof import('./follow-log.ts')

mock.module('./follow-log.ts', {
  namedExports: {
    ...real,
    followPodLog: (
      _config: unknown,
      _target: unknown,
      sink: Writable,
      options: k8s.LogOptions,
      onEnd: (error?: Error) => void,
    ) => {
      const ctrl = new AbortController()

      follows.push({ options, sink, onEnd, ctrl })

      return Promise.resolve(ctrl)
    },
  },
})
mock.module('./client.ts', {
  namedExports: {
    withAuthRetry: (_context: string, run: () => unknown) => run(),
    getClients: () => ({
      kc: {},
      appsApi: {
        readNamespacedDeployment: () => ({ spec: { selector: { matchLabels: { app: 'web' } } } }),
      },
      coreApi: {
        listNamespacedPod: () => ({
          items: [
            { metadata: { name: 'web-1', uid: 'u1' }, spec: { containers: [{ name: 'app' }] } },
          ],
        }),
      },
    }),
  },
})
mock.module('./rows-workloads.ts', { namedExports: { podMatchesSelector: () => true } })

const { startWorkloadLogStream, stopWorkloadLogStream } = await import('./log-stream.ts')
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

function page() {
  const events: WorkloadLogEvent[] = []
  const owner = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (_channel: string, event: WorkloadLogEvent) => events.push(event),
  }) as unknown as WebContents

  return {
    owner,
    messages: () =>
      events.flatMap((e) => (e.type === 'lines' ? e.lines.map((l) => l.message) : [])),
    warnings: () => events.filter((e) => e.type === 'warning'),
  }
}

async function write(follow: Follow | undefined, text: string) {
  assert.ok(follow)
  await new Promise<void>((resolve) => follow.sink.write(text, () => resolve()))
}

test('a stream that breaks off is followed again from its last line', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  follows.length = 0
  const { owner, messages, warnings } = page()
  const sessionId = startWorkloadLogStream(
    'ctx',
    'Deployment',
    'ns',
    'web',
    { tailLines: 100 },
    owner,
  )

  await settle()
  assert.equal(follows.length, 1)
  assert.deepEqual(follows[0].options, { follow: true, tailLines: 100, timestamps: true })
  await write(follows[0], '2026-01-01T00:00:01.5Z a\n2026-01-01T00:00:02.25Z b\n')

  // The body ends with an error, as undici's body timeout or a dropped connection does.
  follows[0].onEnd(new Error('terminated'))
  assert.equal(warnings().length, 1, 'the page hears about the lost stream')
  t.mock.timers.tick(5_000)
  await settle()
  assert.equal(follows.length, 2, 'the next pass follows it again')
  assert.deepEqual(follows[1].options, {
    follow: true,
    timestamps: true,
    sinceTime: '2026-01-01T00:00:02.25Z',
  })
  // The server repeats that second; only the line after it is new.
  await write(
    follows[1],
    '2026-01-01T00:00:02Z replayed\n2026-01-01T00:00:02.25Z b\n2026-01-01T00:00:02.75Z c\n',
  )
  assert.deepEqual(messages(), ['a', 'b', 'c'])

  // A second break reconnects again without warning the page twice.
  follows[1].onEnd(new Error('terminated'))
  t.mock.timers.tick(5_000)
  await settle()
  assert.equal(follows.length, 3)
  assert.equal(follows[2].options.sinceTime, '2026-01-01T00:00:02.75Z')
  assert.equal(warnings().length, 1)

  // A clean end (the container stopped) is not followed again.
  follows[2].onEnd()
  t.mock.timers.tick(5_000)
  await settle()
  assert.equal(follows.length, 3)

  stopWorkloadLogStream(sessionId)
})

test('stopping the view aborts the live stream and ignores its end', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  follows.length = 0
  const { owner, warnings } = page()
  const sessionId = startWorkloadLogStream('ctx', 'Deployment', 'ns', 'web', {}, owner)

  await settle()
  stopWorkloadLogStream(sessionId)
  assert.equal(follows[0].ctrl.signal.aborted, true)
  follows[0].onEnd(new Error('This operation was aborted'))
  t.mock.timers.tick(5_000)
  await settle()
  assert.equal(follows.length, 1)
  assert.equal(warnings().length, 0)
})
