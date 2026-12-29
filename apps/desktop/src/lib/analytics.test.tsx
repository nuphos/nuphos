// The real posthog-js in a DOM, with every way out of the page recorded: what
// matters is what leaves this computer, not which options were passed.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Window } from 'happy-dom'

import type * as Analytics from './analytics'
import type { UserInfo } from '../types'
import type { PostHog } from 'posthog-js'

const HOST = 'https://analytics.example.test'
const requests: string[] = []
const dom = new Window({ url: 'https://app.example.test/' })
const sent = (url: unknown) => {
  requests.push(String(url))
}

// Every answer carries what PostHog's remote config says for our project. It turns
// on everything the project can turn on remotely; the app's own config must win.
const body = JSON.stringify({
  autocapture_opt_out: false,
  autocaptureExceptions: true,
  heatmaps: true,
  captureDeadClicks: true,
  sessionRecording: { endpoint: '/s/' },
})

Object.assign(dom, {
  fetch: (url: unknown) => {
    sent(url)

    return Promise.resolve(new Response(body, { headers: { 'content-type': 'application/json' } }))
  },
  XMLHttpRequest: class {
    open(_method: string, url: string) {
      sent(url)
    }
    setRequestHeader() {}
    send() {}
  },
})
// posthog-js sends nothing from a browser it takes for an automated one.
Object.defineProperty(dom.navigator, 'webdriver', { value: false })
Object.assign(dom.navigator, {
  sendBeacon: (url: unknown) => {
    sent(url)

    return true
  },
})

// Whether main says usage data is sent, and the listener it tells about a change.
let usage = false
let changed: (send: boolean) => void = () => {}

Object.assign(dom, {
  api: {
    sendUsageData: () => usage,
    onSendUsageDataChanged: (listener: (send: boolean) => void) => {
      changed = listener
    },
  },
})
for (const [key, value] of Object.entries({
  window: dom,
  self: dom,
  document: dom.document,
  navigator: dom.navigator,
  location: dom.location,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  Element: dom.Element,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  MouseEvent: dom.MouseEvent,
  fetch: dom.fetch,
  XMLHttpRequest: dom.XMLHttpRequest,
}))
  Object.defineProperty(globalThis, key, { value, configurable: true })
process.env.VITE_POSTHOG_KEY = 'phc_test'
process.env.VITE_POSTHOG_HOST = HOST

const user = {
  id: 'user-1',
  email: 'someone@example.com',
  name: 'Some One',
  username: 'someone',
} as UserInfo
const TITLE = 'Quarterly payroll export'
const button = dom.document.createElement('button')

button.textContent = TITLE
button.setAttribute('title', TITLE)
button.setAttribute('aria-label', TITLE)
// posthog-js reads attributes by index, which happy-dom's attribute map does not offer.
Object.defineProperty(button, 'attributes', { value: [...button.attributes] })
dom.document.body.append(button)

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
const use = async (analytics: typeof Analytics) => {
  analytics.identifyUser(user)
  analytics.track('app_ready')
  analytics.trackPageview({ pathname: '/', href: 'https://app.example.test/' })
  button.click()
  await settle()
}

test('usage analytics stays off a self-hosted backend, and on Cloud sends only named events', async () => {
  const analytics = await import('./analytics')
  const posthog = (await import('posthog-js')).default as PostHog
  const events: { event: string }[] = []

  // A self-hosted backend: PostHog is never started, whatever the app does.
  analytics.initAnalytics()
  await use(analytics)
  assert.equal(posthog.__loaded, false)
  assert.deepEqual(requests, [])

  // The backend becomes Nuphos Cloud: analytics starts.
  usage = true
  changed(true)
  posthog.on('eventCaptured', (event: { event: string }) => events.push(event))
  await settle()
  await use(analytics)
  const names = () => events.map((event) => event.event)

  assert.ok(names().includes('app_ready'), 'a named product event is sent')
  assert.ok(requests.length > 0 && requests.every((url) => url.startsWith(HOST)))
  // No autocapture, so nothing of what the button says leaves either.
  assert.ok(!names().includes('$autocapture'), JSON.stringify(names()))
  assert.ok(!JSON.stringify(events).includes(TITLE))
  // No session replay, exception autocapture, heatmaps or dead clicks, whatever
  // the project setting says.
  assert.equal(posthog.sessionRecording?.status, 'disabled')
  assert.equal(posthog.exceptionObserver?.isEnabled, false)
  assert.equal(posthog.heatmaps?.isEnabled, false)
  assert.ok(!names().some((name) => name.startsWith('$$heatmap') || name === '$dead_click'))
  assert.equal(posthog.deadClicksAutocapture?.isEnabled(posthog.deadClicksAutocapture), false)

  // A handled failure is one renderer_error event, not also an exception.
  analytics.trackError({ source: 'toast', phase: 'api_error', message: 'Request failed' })
  await settle()
  assert.ok(names().includes('renderer_error'))
  assert.ok(!names().includes('$exception'), JSON.stringify(names()))

  // An unbound cloud account page: the identifiers in the backend's error text
  // stay out of the event.
  analytics.trackError({
    source: 'toast',
    phase: 'api_error',
    message: 'Cloud account unavailable',
    description: 'account 123456789012 is not bound; arn:aws:iam::123456789012:role/Example',
  })
  await settle()
  const rendererErrors = events.filter((event) => event.event === 'renderer_error')

  assert.equal(rendererErrors.length, 2)
  assert.ok(
    !JSON.stringify(rendererErrors).includes('123456789012'),
    JSON.stringify(rendererErrors),
  )
  assert.match(JSON.stringify(rendererErrors.at(-1)), /account \[redacted_id\] is not bound/)

  // Debugging telemetry skips person processing; product events keep it.
  analytics.track('agent_end_effects_deferred', { stream_id: 'st1' })
  await settle()
  const profile = (name: string) =>
    (events.findLast((event) => event.event === name) as { properties?: Record<string, unknown> })
      ?.properties?.$process_person_profile

  assert.equal(profile('agent_end_effects_deferred'), false)
  assert.equal(profile('app_ready'), true)

  // Back to a self-hosted backend during the same session: nothing more is sent.
  usage = false
  changed(false)
  await settle()
  requests.length = 0
  events.length = 0
  await use(analytics)
  analytics.resetAnalytics()
  await settle()
  assert.deepEqual(events, [])
  assert.deepEqual(requests, [])
})

test('a captured exception leaves the app with its message and stack redacted', async () => {
  const analytics = await import('./analytics')
  const posthog = (await import('posthog-js')).default as PostHog
  const exceptions: { properties?: Record<string, unknown> }[] = []
  // A fake key built at runtime, so no key-shaped literal sits in the source.
  const fakeKey = `sk-${'fake0123'.repeat(6)}`

  usage = true
  changed(true)
  await settle()
  posthog.on('eventCaptured', (event: { event: string; properties?: Record<string, unknown> }) => {
    if (event.event === '$exception') exceptions.push(event)
  })

  const error = new Error(`Missing environment variable: \`${fakeKey}\``)

  analytics.captureRendererException(error, { kind: 'window_error' })
  await settle()

  assert.equal(exceptions.length, 1)
  const exceptionList = JSON.stringify(exceptions[0].properties?.$exception_list)

  assert.ok(exceptionList.includes('[redacted_key]'), exceptionList)
  assert.ok(!JSON.stringify(exceptions).includes(fakeKey), exceptionList)
  // The caller's error is left as it was.
  assert.ok(error.message.includes(fakeKey))
})

test('a captured exception leaves the app without identifiers or local paths', async () => {
  const analytics = await import('./analytics')
  const posthog = (await import('posthog-js')).default as PostHog
  const exceptions: { properties?: Record<string, unknown> }[] = []

  usage = true
  changed(true)
  await settle()
  posthog.on('eventCaptured', (event: { event: string; properties?: Record<string, unknown> }) => {
    if (event.event === '$exception') exceptions.push(event)
  })

  const detail =
    'role arn:aws:iam::123456789012:role/demo in 123456789012, ' +
    'open /Users/jane/secret/config.json from file:///Users/jane/app/main.js'

  analytics.captureRendererException(new Error(detail, { cause: new Error(detail) }))
  await settle()

  assert.equal(exceptions.length, 1)
  const list = exceptions[0].properties?.$exception_list as { value: string }[]
  const redacted = 'role [redacted_arn] in [redacted_id], open [redacted_path] from [redacted_path]'

  assert.deepEqual(
    list.map(({ value }) => value),
    [redacted, redacted],
  )
})

// Raises the app's own window events on a mounted error boundary, and returns
// what each one sent.
async function sentByErrorBoundary(raised: { type: string; props: Record<string, unknown> }[]) {
  const { AppErrorBoundary } = await import('../components/AppErrorBoundary')
  const posthog = (await import('posthog-js')).default as PostHog
  const sentExceptions: { type: string; value: string }[] = []
  const boundary = new AppErrorBoundary({ children: null })

  usage = true
  changed(true)
  await settle()
  const stop = posthog.on(
    'eventCaptured',
    (event: { event: string; properties?: Record<string, unknown> }) => {
      if (event.event !== '$exception') return
      const [{ type, value }] = event.properties?.$exception_list as typeof sentExceptions

      sentExceptions.push({ type, value })
    },
  )

  boundary.componentDidMount()
  for (const { type, props } of raised) dom.dispatchEvent(Object.assign(new dom.Event(type), props))
  boundary.componentWillUnmount()
  await settle()
  stop()

  return sentExceptions
}

test('a promise rejected with an object is redacted as the same object thrown is', async () => {
  const value = {
    detail: 'read C:\\Users\\jane\\.kube\\config failed',
    log: 'open failed\n/Users/jane/secret/config.json',
    nested: [{ account: 'in 123456789012' }],
  }
  const [thrown, rejected] = await sentByErrorBoundary([
    { type: 'error', props: { error: value } },
    { type: 'unhandledrejection', props: { reason: value } },
  ])

  assert.deepEqual(rejected, {
    type: 'Error',
    value:
      '{"detail":"read [redacted_path] failed","log":"open failed\\n[redacted_path]",' +
      '"nested":[{"account":"in [redacted_id]"}]}',
  })
  assert.deepEqual(rejected, thrown)
})

test('a promise rejected with an error, a string or nothing keeps its type and message', async () => {
  const reasons = [new TypeError('not a function'), 'plain text', null, undefined]

  assert.deepEqual(
    await sentByErrorBoundary(
      reasons.map((reason) => ({ type: 'unhandledrejection', props: { reason } })),
    ),
    [
      { type: 'TypeError', value: 'not a function' },
      { type: 'Error', value: 'plain text' },
      { type: 'Error', value: 'Unhandled promise rejection' },
      { type: 'Error', value: 'Unhandled promise rejection' },
    ],
  )
})

test('the component stack sent with an exception is redacted', async () => {
  const analytics = await import('./analytics')
  const posthog = (await import('posthog-js')).default as PostHog
  const exceptions: { properties?: Record<string, unknown> }[] = []
  // A fake key built at runtime, so no key-shaped literal sits in the source.
  const fakeKey = `sk-${'fake0123'.repeat(6)}`

  usage = true
  changed(true)
  await settle()
  posthog.on('eventCaptured', (event: { event: string; properties?: Record<string, unknown> }) => {
    if (event.event === '$exception') exceptions.push(event)
  })

  analytics.captureRendererException(new Error('render failed'), {
    kind: 'react_render_error',
    componentStack: `\n    at Panel (http://localhost:5173/src/Panel.tsx?t=${fakeKey}:1:1)`,
  })
  await settle()

  assert.equal(exceptions.length, 1)
  const componentStack = String(exceptions[0].properties?.componentStack)

  assert.ok(!componentStack.includes(fakeKey), componentStack)
  assert.ok(componentStack.includes('at Panel ('), componentStack)
})

test('a pageview of a route template leaves the app without ids, paths or a visited address', async () => {
  const analytics = await import('./analytics')
  const { emptyNavigation, pageLocationForNavigation, routeTemplate } = await import('./appRoutes')
  const posthog = (await import('posthog-js')).default as PostHog
  const pageviews: { properties?: Record<string, unknown> }[] = []

  usage = true
  changed(true)
  await settle()
  posthog.on('eventCaptured', (event: { event: string; properties?: Record<string, unknown> }) => {
    if (event.event === '$pageview') pageviews.push(event)
  })

  const team = { kind: 'team', teamId: 'team1' } as const
  const aws = { kind: 'aws-account', teamId: 'team1', accountId: '682033483399' } as const
  const pages = [
    emptyNavigation(team, 'team.files', { filter: '/workspace/payroll.md' }),
    emptyNavigation(team, 'team.browser', { browserUrl: 'https://example.com/?q=private' }),
    emptyNavigation(aws, 'aws.s3', {
      s3Detail: { bucket: 'payroll-bucket', region: '', prefix: 'exports/2026/' },
    }),
  ]

  for (const nav of pages) {
    analytics.trackPageview(routeTemplate(() => pageLocationForNavigation(nav)))
  }
  await settle()

  assert.deepEqual(
    pageviews.map((event) => [event.properties?.$current_url, event.properties?.pathname]),
    [
      ['/teams/:param/files', '/teams/:param/files'],
      ['/teams/:param/browser', '/teams/:param/browser'],
      [
        '/teams/:param/infra/aws/:param/s3-buckets/:param/:param',
        '/teams/:param/infra/aws/:param/s3-buckets/:param/:param',
      ],
    ],
  )
  const reported = JSON.stringify(pageviews)

  for (const part of ['team1', '682033483399', 'payroll', 'exports', 'example.com', 'private']) {
    assert.ok(!reported.includes(part), reported)
  }
})
