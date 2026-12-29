import assert from 'node:assert/strict'
import { before, mock, test } from 'node:test'

import type * as Analytics from './analytics.ts'

const calls: string[] = []
const exceptions: unknown[] = []
const exceptionProperties: unknown[] = []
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
        captureException(error: unknown, _distinctId: string, properties?: unknown) {
          exceptions.push(error)
          exceptionProperties.push(properties)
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

  analytics.initMainAnalytics('9.8.7')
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
  fresh.initMainAnalytics('9.8.7')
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
  fresh.initMainAnalytics('9.8.7')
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
  fresh.initMainAnalytics('9.8.7')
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
  fresh.initMainAnalytics('9.8.7')
  exceptions.length = 0

  const email = 'alice@example.com'
  const error = new Error(`request failed\n    at ${email} said hi`)

  fresh.captureMainException(error)

  const sent = exceptions[0] as Error

  assert.ok(!String(sent.stack).includes(email), String(sent.stack))
  assert.match(String(sent.stack), /\n {4}at \[redacted_email\] said hi\n/)
  assert.match(String(sent.stack), /\n {4}at .*analytics\.test\.ts/, 'stack frames are kept')
})

test('an email address in a stack frame is redacted, a package version is not', async () => {
  const fresh = await freshAnalytics('frame-email')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptions.length = 0

  const error = new Error('request failed')
  const pkg = '/app/node_modules/.pnpm/@scope+pkg@1.2.3_react@18.2.0/node_modules/pkg/index.js'

  error.stack = [
    'Error: request failed',
    '    at load (https://cdn.example.com/u/someone@example.com/app.js:1:2)',
    `    at get (${pkg}:3:4)`,
  ].join('\n')
  fresh.captureMainException(error)

  const stack = String((exceptions[0] as Error).stack)

  assert.ok(!stack.includes('someone@example.com'), stack)
  assert.ok(stack.includes('[redacted_email]'), stack)
  assert.ok(stack.includes(pkg), stack)
})

test('the properties sent with an exception are redacted too', async () => {
  const fresh = await freshAnalytics('properties')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptionProperties.length = 0

  fresh.captureMainException(new Error('boom'), {
    kind: 'uncaught_exception',
    detail: `while loading ${fakeKey}`,
    attempt: 2,
  })

  assert.deepEqual(exceptionProperties[0], {
    current_version: '9.8.7',
    kind: 'uncaught_exception',
    detail: 'while loading [redacted_key]',
    attempt: 2,
  })
})

test('every exception carries the app version', async () => {
  const fresh = await freshAnalytics('version')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptionProperties.length = 0

  fresh.captureMainException(new Error('boom'), { kind: 'uncaught_exception' })
  fresh.captureMainException(new Error('boom'))

  assert.deepEqual(exceptionProperties, [
    { current_version: '9.8.7', kind: 'uncaught_exception' },
    { current_version: '9.8.7' },
  ])
})

test('when the stack no longer holds the message, frames are found from the top', async () => {
  const fresh = await freshAnalytics('message-not-found')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptions.length = 0

  const email = 'alice@example.com'
  const error = new Error(`lookup failed for ${email}`)

  // The message is changed after the error was created, so the stack header
  // still holds the old one and the new message is not found in the stack.
  error.message = 'request timed out'
  fresh.captureMainException(error)

  const stack = String((exceptions[0] as Error).stack)

  assert.ok(!stack.includes(email), stack)
  assert.ok(stack.startsWith('Error: request timed out\n'), stack)
  assert.match(stack, /\n {4}at .*analytics\.test\.ts/, 'stack frames are kept')
})

test('an exception reaches PostHog without identifiers or local paths in its messages', async () => {
  const fresh = await freshAnalytics('identifiers')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptions.length = 0

  const detail =
    'role arn:aws:iam::123456789012:role/demo in 123456789012, ' +
    'run 3f2b8c1a-9d4e-4f6a-8b2c-1a2b3c4d5e6f item 0123456789abcdef01234567, ' +
    'open /Users/jane/secret/config.json from file:///Users/jane/app/main.js'
  const redacted =
    'role [redacted_arn] in [redacted_id], run [redacted_id] item [redacted_id], ' +
    'open [redacted_path] from [redacted_path]'

  fresh.captureMainException(new Error(detail, { cause: new Error(detail) }))
  fresh.captureMainException(detail)

  const [sent, rejection] = exceptions as Error[]

  assert.equal(sent.message, redacted)
  assert.equal(String(sent.stack).split('\n')[0], `Error: ${redacted}`)
  assert.equal((sent.cause as Error).message, redacted)
  assert.equal(String((sent.cause as Error).stack).split('\n')[0], `Error: ${redacted}`)
  assert.equal(rejection.message, redacted)
  assert.match(String(sent.stack), /\n {4}at .*analytics\.test\.ts/, 'stack frames are kept')
})
