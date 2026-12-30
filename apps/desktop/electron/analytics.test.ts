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

// A module instance of its own per test, as at a launch.
const freshAnalytics = async (label: string) =>
  (await import(`./analytics.ts?case=${label}`)) as typeof Analytics

// Made-up content of the kind an error message quotes.
const QUOTED =
  'Command failed: cd /Users/fake-user/fake-project && deploy fake-host.example.test\n' +
  '    at fake-host.example.test:443:1'

// A fake key built at runtime, so no key-shaped literal sits in the source.
const fakeKey = `sk-${'fake0123'.repeat(6)}`

const everything = (error: unknown): string =>
  error instanceof Error
    ? `${error.name}\n${error.message}\n${error.stack}\n${everything(error.cause)}`
    : ''

test('an exception reaches PostHog with its type and frames, not what it quotes', async () => {
  const fresh = await freshAnalytics('content')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptions.length = 0

  const original = new TypeError(QUOTED, { cause: new RangeError(QUOTED) })

  fresh.captureMainException(original, { kind: 'uncaught_exception' })
  fresh.captureMainException({ body: QUOTED }, { kind: 'unhandled_rejection' })

  assert.equal(exceptions.length, 2)
  const [sent, rejection] = exceptions as Error[]

  assert.equal(sent.name, 'TypeError')
  assert.equal((sent.cause as Error).name, 'RangeError')
  assert.doesNotMatch(everything(sent), /fake/)
  assert.match(String(sent.stack), /\n {4}at .*analytics\.test\.ts:\d+:\d+/)
  assert.equal(rejection.message, 'Non-Error value thrown')
  assert.doesNotMatch(everything(rejection), /fake/)
  // The caller's error is left as it was.
  assert.equal(original.message, QUOTED)
})

test('stack frames name the file, not the folders it is installed under', async () => {
  const fresh = await freshAnalytics('frames')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptions.length = 0

  const error = new Error('socket hang up')

  error.stack = [
    'Error: socket hang up',
    '    at get (file:///Users/Fake User/Applications/Nuphos.app/app.asar/main.js:1:2)',
    '    at async C:\\Users\\fake-user\\AppData\\Local\\Nuphos\\main.js:3:4',
    '    at send (/home/fake-user/nuphos/analytics.js:5:6)',
    '    at paint (app://./assets/index.js:7:8)',
    '    at run (\\\\fake-server\\fake-share\\app\\preload.js:9:10)',
    '    at node:internal/process/task_queues:95:5',
  ].join('\n')
  fresh.captureMainException(error)

  assert.equal(
    (exceptions[0] as Error).stack,
    [
      'Error',
      '    at get (main.js:1:2)',
      '    at async main.js:3:4',
      '    at send (analytics.js:5:6)',
      '    at paint (app://./assets/index.js:7:8)',
      '    at run (preload.js:9:10)',
      '    at node:internal/process/task_queues:95:5',
    ].join('\n'),
  )
})

test('an email address in a stack frame is redacted', async () => {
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
  assert.match(stack, /at get \(index\.js:3:4\)/)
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

test('a changed message or a stack that is not a string sends no lines', async () => {
  const fresh = await freshAnalytics('odd-stacks')

  fresh.setMainAnalyticsEnabled(true)
  fresh.initMainAnalytics('9.8.7')
  exceptions.length = 0

  const changed = new Error('first\n    at fake-secret (/fake/file.js:1:2)')

  assert.ok(changed.stack?.includes('fake-secret'))
  changed.message = 'changed'
  fresh.captureMainException(changed)
  fresh.captureMainException(Object.assign(new Error('boom'), { stack: 42 }))

  assert.deepEqual(
    (exceptions as Error[]).map((error) => error.stack),
    ['Error', 'Error'],
  )
})
