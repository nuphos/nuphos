import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

let subscribed = true

const { voiceTranscriptionsRoutes } = await import('@/routes/voice-transcriptions')

const app = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('teamId', '64b5f1c2e4b0a1d2c3e4f501' as VerifiedTeamId)
  await next()
})
app.route('/', voiceTranscriptionsRoutes)
app.onError(errorHandler)

const realFetch = globalThis.fetch
const realVoice = config.voice
const realEntitlementsUrl = config.entitlementsUrl
let sent: FormData | null = null

const refusal = {
  allowed: false,
  code: 'subscription_required',
  message: 'Voice input is included with a subscription.',
}

/** The entitlements service's answer; other requests get `upstream`, OpenAI's. */
function serve(upstream: (url: string, init: RequestInit) => Promise<Response>) {
  globalThis.fetch = ((url: string, init: RequestInit) =>
    url.startsWith('http://entitlements.test/')
      ? Promise.resolve(Response.json(subscribed ? { allowed: true } : refusal))
      : upstream(url, init)) as typeof fetch
}

let sentTo = ''
let languages: { code: string }[] = [{ code: 'zh' }]

beforeEach(() => {
  subscribed = true
  sent = null
  sentTo = ''
  languages = [{ code: 'zh' }]
  config.voice = { openaiApiKey: 'sk-test', openaiBaseUrl: 'https://api.openai.com/v1' }
  config.entitlementsUrl = 'http://entitlements.test'
  serve(async (url, init) => {
    sentTo = url
    sent = init.body as FormData

    return Response.json({ text: '你好', languages })
  })
})

afterEach(() => {
  globalThis.fetch = realFetch
  config.voice = realVoice
  config.entitlementsUrl = realEntitlementsUrl
})

function transcribe(fields: Record<string, string | Blob> = {}) {
  const form = new FormData()

  for (const [name, value] of Object.entries(fields)) form.append(name, value)

  return app.request('/', { method: 'POST', body: form })
}

const audio = new File([new Uint8Array([1, 2, 3])], 'dictation.m4a', { type: 'audio/m4a' })

async function expectTranscriptionFailure(code: string) {
  const res = await transcribe({ file: audio })

  expect(res.status).toBe(503)
  expect(await res.json()).toEqual({
    error: { code, message: "The recording couldn't be transcribed." },
  })
}

describe('POST /teams/:teamId/voice-transcriptions', () => {
  test('transcribes a subscribed team’s recording with the server key', async () => {
    const res = await transcribe({ file: audio, prompt: 'Nuphos' })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ text: '你好', language: 'chinese' })
    expect(sent?.get('model')).toBe('gpt-transcribe')
    expect(sent?.get('response_format')).toBeNull()
    expect(sent?.get('prompt')).toBe('Nuphos')
    expect(sent?.get('file')).toBeInstanceOf(File)
    expect(sentTo).toBe('https://api.openai.com/v1/audio/transcriptions')
  })

  test('gives no language when the reply names another one or none', async () => {
    for (const reply of [[{ code: 'en' }], []]) {
      languages = reply

      expect(await (await transcribe({ file: audio })).json()).toEqual({
        text: '你好',
        language: null,
      })
    }
  })

  test('sends the recording to OPENAI_BASE_URL when it is set', async () => {
    config.voice = { openaiApiKey: 'sk-test', openaiBaseUrl: 'http://127.0.0.1:4010/v1' }

    expect((await transcribe({ file: audio })).status).toBe(200)
    expect(sentTo).toBe('http://127.0.0.1:4010/v1/audio/transcriptions')
  })

  test('refuses a team without a subscription', async () => {
    subscribed = false
    const res = await transcribe({ file: audio })

    expect(res.status).toBe(402)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'subscription_required',
    )
    expect(sent).toBeNull()
  })

  test('lets every team in when the deployment has no entitlements service', async () => {
    subscribed = false
    config.entitlementsUrl = undefined

    expect((await transcribe({ file: audio })).status).toBe(200)
  })

  test('is unavailable without a server key', async () => {
    config.voice = { openaiBaseUrl: 'https://api.openai.com/v1' }

    expect((await transcribe({ file: audio })).status).toBe(503)
  })

  test('needs a file', async () => {
    expect((await transcribe({ prompt: 'x' })).status).toBe(400)
  })

  test.each([
    [429, 'requests', 'insufficient_quota', 'transcription_quota_exhausted'],
    [429, 'insufficient_quota', null, 'transcription_quota_exhausted'],
    [429, 'credit_balance_exhausted', 'rate_limit_exceeded', 'transcription_quota_exhausted'],
    [429, 'rate_limit_error', 'credit_balance_exhausted', 'transcription_quota_exhausted'],
    [429, 'requests', 'rate_limit_exceeded', 'transcription_busy'],
    [429, 'INSUFFICIENT_QUOTA', 'insufficient_quota_retry', 'transcription_busy'],
    [429, 'proxy_error', { code: 'insufficient_quota' }, 'transcription_busy'],
    [401, 'auth_error', 'invalid_api_key', 'transcription_unavailable'],
    [403, 'auth_error', 'insufficient_quota', 'transcription_unavailable'],
    [500, 'server_error', null, 'transcription_unavailable'],
    [503, 'server_error', null, 'transcription_unavailable'],
    [400, 'invalid_request_error', 'insufficient_quota', 'transcription_failed'],
    [200, 'invalid_reply', null, 'transcription_failed'],
  ])('maps upstream %i with type %s and code %s to %s', async (status, type, code, expected) => {
    serve(async () =>
      Response.json({ error: { type, code, message: 'private provider details' } }, { status }),
    )

    await expectTranscriptionFailure(expected)
  })

  test.each([
    [429, 'transcription_busy'],
    [502, 'transcription_unavailable'],
    [200, 'transcription_failed'],
  ])('handles a non-JSON upstream %i reply as %s', async (status, expected) => {
    serve(async () => new Response('private provider details', { status }))

    await expectTranscriptionFailure(expected)
  })

  test.each([
    [new DOMException('private timeout details', 'TimeoutError'), 'transcription_timeout'],
    [new TypeError('private transport details'), 'transcription_unavailable'],
  ])('maps fetch rejection %s to %s', async (error, expected) => {
    serve(() => Promise.reject(error))

    await expectTranscriptionFailure(expected)
  })

  test('reports a timeout while reading a successful upstream response', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new DOMException('private timeout details', 'TimeoutError'))
      },
    })

    serve(async () => new Response(body))

    await expectTranscriptionFailure('transcription_timeout')
  })

  test('reports an OpenAI failure, logging its status and code without the message', async () => {
    serve(async () =>
      Response.json(
        { error: { message: 'bad key sk-abc', type: 'requests', code: 'insufficient_quota' } },
        { status: 429 },
      ),
    )
    const logged = spyOn(console, 'error').mockImplementation(() => {})

    try {
      await expectTranscriptionFailure('transcription_quota_exhausted')
      const lines = logged.mock.calls.map(([line]) => String(line))
      const line = lines.find((entry) => entry.includes('voice.transcription.upstream_failed'))

      expect(JSON.parse(line ?? '{}')).toMatchObject({
        upstreamStatus: 429,
        upstreamErrorType: 'requests',
        upstreamErrorCode: 'insufficient_quota',
      })
      expect(line).not.toContain('sk-abc')
    } finally {
      logged.mockRestore()
    }
  })
})

describe('GET /teams/:teamId/voice-transcriptions/access', () => {
  const access = () => app.request('/access')
  const code = async (res: Response) =>
    ((await res.json()) as { error: { code: string } }).error.code

  test('lets a subscribed team record', async () => {
    const res = await access()

    expect(res.status).toBe(204)
    expect(sent).toBeNull()
  })

  test('refuses a team without a subscription, as a transcription would', async () => {
    subscribed = false
    const res = await access()

    expect(res.status).toBe(402)
    expect(await code(res)).toBe('subscription_required')
  })

  test('lets every team in when the deployment has no entitlements service', async () => {
    subscribed = false
    config.entitlementsUrl = undefined

    expect((await access()).status).toBe(204)
  })

  test('is unavailable without a server key, before any plan check', async () => {
    subscribed = false
    config.voice = { openaiBaseUrl: 'https://api.openai.com/v1' }
    const res = await access()

    expect(res.status).toBe(503)
    expect(await code(res)).toBe('voice_unavailable')
  })
})
