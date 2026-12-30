// The real posthog-node, which reads the files that stack frames name.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'

test('no line of a file named by a stack frame is sent', async (t) => {
  delete process.env.VITE_DEV_SERVER_URL
  const bodies: Promise<string>[] = []

  t.mock.method(globalThis, 'fetch', (_url: unknown, init?: RequestInit) => {
    bodies.push(sentBody(init?.body))

    return Promise.resolve(new Response('{}'))
  })
  const analytics = await import('./analytics.ts')

  analytics.setMainAnalyticsEnabled(true)
  analytics.initMainAnalytics('9.8.7')
  const error = new Error('boom')

  // A frame whose file name also exists in the folder the app was started from.
  error.stack = 'Error: boom\n    at run (/made-up/folder/package.json:2:1)'
  analytics.captureMainException(error)
  await analytics.shutdownMainAnalytics()
  const body = (await Promise.all(bodies)).join('')

  assert.match(body, /package\.json/)
  assert.doesNotMatch(body, /context_line|k8s-gui/)
})

const sentBody = async (body: unknown): Promise<string> =>
  typeof body === 'string' ? body : gunzipSync(await (body as Blob).arrayBuffer()).toString('utf8')
