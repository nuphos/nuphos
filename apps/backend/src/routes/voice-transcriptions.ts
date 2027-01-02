import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'

import { config } from '@/config'
import { teamVcpuLimit } from '@/lib/agent/devices/box-instabox-limit'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'

/** OpenAI's own upload limit for a transcription. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024

/**
 * Voice input from the mobile apps: the recording is transcribed by OpenAI
 * with the deployment's key. It is part of a subscription, so a team
 * without one is refused; a deployment with no billing service has no plans
 * and lets every team use it.
 */
const router = createRouter(
  '/teams/:teamId/voice-transcriptions',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

/** Refuses a team that cannot use voice input, as both routes answer it. */
async function assertVoiceAccess(teamId: string) {
  if (!config.voice.openaiApiKey) {
    throw new AppError(503, 'voice_unavailable', 'Voice input is not available on this server.')
  }
  if (config.box.billingUrl && !(await teamVcpuLimit(teamId)).own) {
    throw new AppError(
      402,
      'subscription_required',
      'Voice input is included with a Nuphos subscription.',
    )
  }
}

/** Never the error message: OpenAI can quote part of the key in it. */
function logUpstreamFailure(status?: number, error?: { type?: unknown; code?: unknown }) {
  logEvent('error', 'voice.transcription.upstream_failed', {
    upstreamStatus: status,
    upstreamErrorType: error?.type,
    upstreamErrorCode: error?.code,
  })
}

function transcriptionFailure(code: string) {
  return new AppError(503, code, "The recording couldn't be transcribed.")
}

function isTranscriptionTimeout(signal: AbortSignal, error: unknown) {
  // This signal is only aborted by the request deadline.
  return signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
}

function upstreamFailureCode(status: number, error?: { type?: unknown; code?: unknown }) {
  if (status === 429) {
    const isQuotaExhausted = [error?.type, error?.code].some(
      (value) => value === 'insufficient_quota' || value === 'credit_balance_exhausted',
    )

    return isQuotaExhausted ? 'transcription_quota_exhausted' : 'transcription_busy'
  }
  if (status === 401 || status === 403 || (status >= 500 && status < 600)) {
    return 'transcription_unavailable'
  }

  return 'transcription_failed'
}

// Asked before recording, so an app does not record a take the team cannot send.
router.handle('teams.voiceTranscriptions.access.list', async (c) => {
  await assertVoiceAccess(c.get('teamId'))

  return c.body(null, 204)
})

router.handle(
  'teams.voiceTranscriptions.create',
  bodyLimit({
    maxSize: MAX_AUDIO_BYTES + 64 * 1024,
    onError: () => {
      throw new AppError(413, 'recording_too_large', 'The recording is too long to transcribe.')
    },
  }),
  async (c) => {
    await assertVoiceAccess(c.get('teamId'))

    const body = await c.req.parseBody()

    if (!(body.file instanceof File)) throw new AppError(400, 'invalid_input', 'file is required')

    const form = new FormData()

    form.append('model', 'gpt-transcribe')
    if (typeof body.prompt === 'string' && body.prompt.trim()) form.append('prompt', body.prompt)
    form.append('file', body.file)

    const signal = AbortSignal.timeout(60_000)
    const res = await fetch(`${config.voice.openaiBaseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.voice.openaiApiKey}` },
      body: form,
      signal,
    }).catch((error: unknown) => {
      logUpstreamFailure()
      throw transcriptionFailure(
        isTranscriptionTimeout(signal, error)
          ? 'transcription_timeout'
          : 'transcription_unavailable',
      )
    })
    const reply = (await res.json().catch((error: unknown) => {
      if (res.ok && isTranscriptionTimeout(signal, error)) {
        logUpstreamFailure(res.status)
        throw transcriptionFailure('transcription_timeout')
      }

      return null
    })) as {
      text?: unknown
      languages?: { code?: unknown }[]
      error?: { type?: unknown; code?: unknown }
    } | null

    if (!res.ok || typeof reply?.text !== 'string') {
      logUpstreamFailure(res.status, reply?.error)
      throw transcriptionFailure(upstreamFailureCode(res.status, reply?.error))
    }

    // The apps read Whisper's language name to pick a Chinese script.
    const code = Array.isArray(reply.languages) ? reply.languages[0]?.code : undefined

    return c.json({ text: reply.text, language: code === 'zh' ? 'chinese' : null })
  },
)

export const voiceTranscriptionsRoutes = router.mount()
