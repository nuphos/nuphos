import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import * as outbound from '@/lib/net/safe-outbound'
import { peerEnv } from '@/lib/test/client-peer'
import { createFeedbackRoutes } from '@/routes/feedback'

import type { FeedbackRateLimitResult, FeedbackReport } from '@/lib/feedback'

const REPORT = {
  type: 'bug',
  title: 'kubectl context missing after connect',
  description: 'get_kubeconfig returned no context for the EKS cluster I just connected.',
}

function setup(limit: FeedbackRateLimitResult = 'allowed') {
  const saved: { report: FeedbackReport; ip: string }[] = []
  const clients: string[] = []
  const app = new Hono()

  app.onError(errorHandler)
  app.route(
    '/feedback',
    createFeedbackRoutes({
      consume: (clientIp) => {
        clients.push(clientIp)

        return Promise.resolve(limit)
      },
      save: (report, ip) => {
        saved.push({ report, ip })

        return Promise.resolve({ id: 'report-1' })
      },
    }),
  )

  // `peer` is the connection the backend would see; the default source reads it
  // (and only it), so it is what a test passes to stand in for a real client.
  const post = (body: unknown, headers: Record<string, string> = {}, peer?: string) =>
    app.request(
      '/feedback',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      },
      peer ? peerEnv(peer) : {},
    )

  return { post, saved, clients }
}

const originalWebhook = config.feedbackWebhook
const webhook = { url: 'https://triage.example.test/events', secret: 'fixture-secret' }

beforeEach(() => {
  config.feedbackWebhook = { url: undefined, secret: undefined }
})
afterEach(() => {
  config.feedbackWebhook = originalWebhook
})

describe('feedback route', () => {
  test('records a valid report for triage', async () => {
    const { post, saved, clients } = setup()
    const response = await post(REPORT, {}, '203.0.113.7')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: 'report-1' })
    expect(saved).toEqual([{ report: REPORT as FeedbackReport, ip: '203.0.113.7' }])
    expect(clients).toEqual(['203.0.113.7'])
  })

  test('a forwarding header cannot move the report off the connection it came from', async () => {
    const { post, saved } = setup()

    // Both headers are the caller's to write; the connection is not.
    await post(
      REPORT,
      { 'CF-Connecting-IP': '198.51.100.4', 'X-Forwarded-For': '192.0.2.1' },
      '203.0.113.7',
    )

    expect(saved.map(({ ip }) => ip)).toEqual(['203.0.113.7'])
  })

  test('rejects invalid reports without consuming quota', async () => {
    const { post, saved, clients } = setup()

    expect((await post({ ...REPORT, type: 'question' })).status).toBe(400)
    expect((await post({ ...REPORT, description: 'short' })).status).toBe(400)
    expect(saved).toEqual([])
    expect(clients).toEqual([])
  })

  test('does not record when the quota is exhausted or unavailable', async () => {
    const limited = setup('limited')
    const unavailable = setup('unavailable')

    expect((await limited.post(REPORT)).status).toBe(429)
    expect((await unavailable.post(REPORT)).status).toBe(503)
    expect([...limited.saved, ...unavailable.saved]).toEqual([])
  })
})

describe('feedback notifications', () => {
  const stubSend = () =>
    spyOn(outbound, 'pinnedFetch').mockResolvedValue(new Response(null, { status: 202 }))
  let send: ReturnType<typeof stubSend>

  beforeEach(() => {
    send = stubSend()
    config.feedbackWebhook = webhook
  })
  afterEach(() => {
    send.mockRestore()
  })

  test('posts only the event and the stored ID to the configured destination', async () => {
    const { post, saved } = setup()

    let savedAtDelivery = 0

    send.mockImplementation(() => {
      savedAtDelivery = saved.length

      return Promise.resolve(new Response(null, { status: 202 }))
    })
    const response = await post({ ...REPORT, source: 'reporter' })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: 'report-1' })
    expect(savedAtDelivery).toBe(1)
    expect(send).toHaveBeenCalledTimes(1)
    const [url, request] = send.mock.calls[0]!

    expect(url).toBe(webhook.url)
    expect(request?.method).toBe('POST')
    expect(new Headers(request?.headers).get('X-Webhook-Secret')).toBe(webhook.secret)
    expect(request?.body).toBe(
      JSON.stringify({ event: 'feedback.created', feedbackId: 'report-1' }),
    )
  })

  test('keeps the report and returns its ID when delivery fails', async () => {
    const { post, saved } = setup()

    send.mockRejectedValueOnce(new Error('receiver unavailable'))
    send.mockResolvedValueOnce(new Response(null, { status: 503 }))
    for (let i = 0; i < 2; i++) {
      const response = await post(REPORT)

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ id: 'report-1' })
    }
    expect(saved).toHaveLength(2)
    expect(send).toHaveBeenCalledTimes(2)
  })

  test('skips delivery when disabled, incomplete or configured with plain HTTP', async () => {
    const { post } = setup()

    for (const settings of [
      { url: undefined, secret: undefined },
      { url: webhook.url, secret: undefined },
      { url: undefined, secret: webhook.secret },
      { url: 'http://triage.example.test/events', secret: webhook.secret },
    ]) {
      config.feedbackWebhook = settings
      expect((await post(REPORT)).status).toBe(200)
    }
    expect(send).not.toHaveBeenCalled()
  })

  test('does not notify for rejected reports', async () => {
    expect((await setup('limited').post(REPORT)).status).toBe(429)
    expect((await setup().post({})).status).toBe(400)
    expect(send).not.toHaveBeenCalled()
  })
})
