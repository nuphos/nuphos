import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { errorHandler } from '@/lib/errors'
import { useBoxInstaboxLimit } from '@/lib/test/doubles/box-instabox-limit'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

let subscribed = true

useBoxInstaboxLimit({
  teamVcpuLimit: async () => ({
    limit: subscribed ? 4 : 0,
    own: subscribed,
    source: subscribed ? 'stripe' : null,
  }),
})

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
const realBillingUrl = config.box.billingUrl
let sent: FormData | null = null
let sentTo = ''
let languages: { code: string }[] = [{ code: 'zh' }]

beforeEach(() => {
  subscribed = true
  sent = null
  sentTo = ''
  languages = [{ code: 'zh' }]
  config.voice = { openaiApiKey: 'sk-test', openaiBaseUrl: 'https://api.openai.com/v1' }
  config.box.billingUrl = 'https://billing.example.com'
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sentTo = url
    sent = init.body as FormData

    return Response.json({ text: '你好', languages })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  config.voice = realVoice
  config.box.billingUrl = realBillingUrl
})

function transcribe(fields: Record<string, string | Blob> = {}) {
  const form = new FormData()

  for (const [name, value] of Object.entries(fields)) form.append(name, value)

  return app.request('/', { method: 'POST', body: form })
}

const audio = new File([new Uint8Array([1, 2, 3])], 'dictation.m4a', { type: 'audio/m4a' })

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

  test('lets every team in when the deployment has no billing service', async () => {
    subscribed = false
    config.box.billingUrl = undefined

    expect((await transcribe({ file: audio })).status).toBe(200)
  })

  test('is unavailable without a server key', async () => {
    config.voice = { openaiBaseUrl: 'https://api.openai.com/v1' }

    expect((await transcribe({ file: audio })).status).toBe(503)
  })

  test('needs a file', async () => {
    expect((await transcribe({ prompt: 'x' })).status).toBe(400)
  })

  test('reports an OpenAI failure, logging its status and code without the message', async () => {
    globalThis.fetch = (async () =>
      Response.json(
        { error: { message: 'bad key sk-abc', type: 'requests', code: 'insufficient_quota' } },
        { status: 429 },
      )) as unknown as typeof fetch
    const logged = spyOn(console, 'error').mockImplementation(() => {})

    try {
      expect((await transcribe({ file: audio })).status).toBe(503)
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

  test('lets every team in when the deployment has no billing service', async () => {
    subscribed = false
    config.box.billingUrl = undefined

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
