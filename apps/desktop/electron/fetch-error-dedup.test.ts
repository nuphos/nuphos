// While the backend is unreachable, backend_request_failed must be sent once
// per route and reason per window. Only the PostHog client is fake; the
// capture path is real.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

type Message = { distinctId: string; event: string; properties?: Record<string, unknown> }

const sent: Message[] = []

mock.module('posthog-node', {
  namedExports: {
    PostHog: class {
      capture(message: Message): void {
        sent.push(message)
      }
    },
  },
})
process.env.POSTHOG_KEY = 'phc_test'

const { initMainAnalytics } = await import('./analytics.ts')
const { backendFailure } = await import('./fetch-error.ts')

initMainAnalytics()
mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
mock.method(console, 'warn', () => 0)

function failed(route: string): Record<string, unknown>[] {
  return sent
    .filter((m) => m.event === 'backend_request_failed' && m.properties?.route === route)
    .map((m) => m.properties ?? {})
}

function timeout(port: number): TypeError {
  const cause = Object.assign(new Error(`connect ETIMEDOUT 10.0.0.1:${String(port)}`), {
    code: 'ETIMEDOUT',
    syscall: 'connect',
  })

  return new TypeError('fetch failed', { cause })
}

test('identical failures inside the window send one event, the next one carries the count', () => {
  backendFailure(timeout(1), '/dedup/a', 'r1')
  backendFailure(timeout(2), '/dedup/a', 'r2')
  backendFailure(timeout(3), '/dedup/a', 'r3')
  assert.equal(failed('/dedup/a').length, 1)
  assert.equal(failed('/dedup/a')[0]?.suppressed_count, 0)

  mock.timers.tick(60_000)
  backendFailure(timeout(4), '/dedup/a', 'r4')
  assert.equal(failed('/dedup/a').length, 2)
  assert.equal(failed('/dedup/a')[1]?.suppressed_count, 2)
  assert.equal(failed('/dedup/a')[1]?.request_id, 'r4')
})

test('a different route or a different reason is sent immediately', () => {
  backendFailure(timeout(1), '/dedup/b', 'r1')
  backendFailure(timeout(1), '/dedup/c', 'r2')
  backendFailure(new Error('self-signed certificate'), '/dedup/b', 'r3')

  assert.equal(failed('/dedup/b').length, 2)
  assert.equal(failed('/dedup/c').length, 1)
})

test('a suppressed failure is still logged with its request id', () => {
  const warn = console.warn as unknown as ReturnType<typeof mock.fn>
  const before = warn.mock.callCount()

  backendFailure(timeout(1), '/dedup/d', 'r1')
  backendFailure(timeout(2), '/dedup/d', 'r2')

  assert.equal(failed('/dedup/d').length, 1)
  assert.equal(warn.mock.callCount() - before, 2)
  assert.match(String(warn.mock.calls.at(-1)?.arguments[0]), /request_id=r2/)
})
