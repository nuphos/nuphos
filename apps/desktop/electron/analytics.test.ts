import assert from 'node:assert/strict'
import { before, mock, test } from 'node:test'

import type * as Analytics from './analytics.ts'

const calls: string[] = []
const exceptions: unknown[] = []
let analytics: typeof Analytics

before(async () => {
  delete process.env.VITE_DEV_SERVER_URL
  mock.module('posthog-node', {
    namedExports: {
      PostHog: class {
        constructor() {
          calls.push('construct')
        }
        enable() {
          calls.push('enable')

          return Promise.resolve()
        }
        disable() {
          calls.push('disable')

          return Promise.resolve()
        }
        captureException(error: unknown) {
          exceptions.push(error)
        }
      },
    },
  })
  analytics = await import('./analytics.ts')
})

test('the setting never builds the client before the app is ready, and toggles it after', () => {
  // watchCrashes applies the saved setting before app ready.
  analytics.setMainAnalyticsEnabled(true)
  assert.deepEqual(calls, [])

  analytics.initMainAnalytics()
  assert.deepEqual(calls, ['construct'])

  analytics.setMainAnalyticsEnabled(false)
  analytics.setMainAnalyticsEnabled(true)
  assert.deepEqual(calls, ['construct', 'disable', 'enable'])
})

test('a client that is off at launch is never built, so nothing can be sent', async () => {
  // A module instance of its own, as at a launch.
  const fresh = (await import(`./analytics.ts?launch=${String(calls.length)}`)) as typeof Analytics
  const before = calls.length

  // What crash-reporter.ts passes for a self-hosted backend, or with the setting off.
  fresh.setMainAnalyticsEnabled(false)
  fresh.initMainAnalytics()
  fresh.setAnalyticsUser('user-1', { email: 'someone@example.com' })
  fresh.captureMain('app_launched')
  fresh.captureMainException(new Error('boom'))
  assert.equal(calls.length, before)
})

// A fake key built at runtime, so no key-shaped literal sits in the source.
const fakeKey = `sk-${'fake0123'.repeat(6)}`

// A module instance of its own per test, as at a launch.
const freshAnalytics = async (label: string) =>
  (await import(`./analytics.ts?case=${label}`)) as typeof Analytics

test('an exception reaches PostHog with its message, stack and causes redacted', async () => {
  const fresh = await freshAnalytics('redact')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics()
  exceptions.length = 0

  const root = new Error(`upstream said ${fakeKey}`)
  const original = new TypeError(`Missing environment variable: \`${fakeKey}\``, { cause: root })

  fresh.captureMainException(original, { kind: 'uncaught_exception' })
  fresh.captureMainException(`plain rejection ${fakeKey}`, { kind: 'unhandled_rejection' })

  assert.equal(exceptions.length, 2)
  const [sent, rejection] = exceptions as Error[]

  assert.equal(sent.name, 'TypeError')
  assert.equal(sent.message, 'Missing environment variable: `[redacted_key]`')
  assert.ok(!String(sent.stack).includes(fakeKey), String(sent.stack))
  assert.match(String(sent.stack), /\n {4}at /, 'stack frames are kept')
  assert.ok(!(sent.cause as Error).message.includes(fakeKey))
  assert.ok(!String((sent.cause as Error).stack).includes(fakeKey))
  assert.ok(!rejection.message.includes(fakeKey), rejection.message)
  // The caller's error is left as it was.
  assert.ok(original.message.includes(fakeKey))
})

test('package paths in stack frames survive redaction', async () => {
  const fresh = await freshAnalytics('frames')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics()
  exceptions.length = 0

  const error = new Error('socket hang up')
  const frame =
    '    at get (/app/node_modules/.pnpm/posthog-node@5.1.0/node_modules/posthog-node/index.js:1:2)'

  error.stack = `Error: socket hang up\n${frame}`
  fresh.captureMainException(error)

  assert.equal((exceptions[0] as Error).stack, `Error: socket hang up\n${frame}`)
})

test('a message line that looks like a frame is still redacted as message text', async () => {
  const fresh = await freshAnalytics('frame-like-message')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics()
  exceptions.length = 0

  const email = 'alice@example.com'
  const error = new Error(`request failed\n    at ${email} said hi`)

  fresh.captureMainException(error)

  const sent = exceptions[0] as Error

  assert.ok(!String(sent.stack).includes(email), String(sent.stack))
  assert.match(String(sent.stack), /\n {4}at \[redacted_email\] said hi\n/)
  assert.match(String(sent.stack), /\n {4}at .*analytics\.test\.ts/, 'stack frames are kept')
})
