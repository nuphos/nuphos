import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

import type { MeetingsConfig } from '@/config/meetings'

type Recall = NonNullable<MeetingsConfig['recall']>

export function recallConfig(): Recall {
  const recall = config.meetings.recall

  if (!recall)
    throw new AppError(503, 'meetings_not_configured', 'Meetings are not set up on this server')

  return recall
}

// Recall answers 401 for a bad API key and 402 when the account is out of credit: no bot joins
// any call until someone fixes the account.
const ACCOUNT_STATUSES = new Set([401, 402])

function recallCode(body: string): string | undefined {
  try {
    const { code } = JSON.parse(body) as { code?: unknown }

    return typeof code === 'string' ? code : undefined
  } catch {
    return undefined
  }
}

/**
 * One log line for every meeting bot that did not make it: Recall refused a request, gave up
 * on the bot, its call ended before it got in, or it never got in. Any reason counts; Recall's
 * codes are only there to read.
 */
export function logMeetingBotFailure(
  reason: 'request_failed' | 'fatal' | 'failed_before_join' | 'join_timeout',
  details: {
    path?: string
    status?: number
    code?: string | null
    sub_code?: string | null
    bot_id?: string
    session_id?: string
    platform?: string
  },
): void {
  logEvent('warn', 'meeting_bot.failed', {
    reason,
    ...details,
    account_level: details.status !== undefined && ACCOUNT_STATUSES.has(details.status),
  })
}

/** A GET without `body`. `done` names the Recall error code that means it is already done. */
async function recallFetch(path: string, body?: object, done?: string): Promise<unknown> {
  const recall = recallConfig()
  const response = await fetch(`https://${recall.region}.recall.ai/api/v1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: recall.apiKey, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    // The webhook handler waits on a status read, so a hung Recall must not hold it.
    signal: AbortSignal.timeout(15_000),
  })

  if (!response.ok) {
    const text = await response.text()
    const code = recallCode(text)

    if (done && code === done) return
    logMeetingBotFailure('request_failed', { path, status: response.status, code })
    throw new AppError(502, 'recall_error', `Recall.ai ${path} failed: ${text}`)
  }

  return response.json()
}

/** Sends a bot into the meeting; its transcript and chat arrive at `webhookUrl`. */
export async function createMeetingBot(input: {
  meetingUrl: string
  botName: string
  /** Base64 JPEG the bot shows as its camera. */
  face: string
  webhookUrl: string
}): Promise<string> {
  const recall = recallConfig()
  const image = { kind: 'jpeg', b64_data: input.face }
  const bot = (await recallFetch('/bot/', {
    meeting_url: input.meetingUrl,
    bot_name: input.botName,
    automatic_video_output: { in_call_recording: image, in_call_not_recording: image },
    // Everyone in the call is told once, pinned for whoever joins later, what the bot is.
    chat: {
      on_bot_join: {
        send_to: 'everyone',
        message: `Hi, I'm ${input.botName}, an AI assistant on Nuphos. I transcribe this call live for the person who sent me; no audio or video is recorded. Ask me to leave at any time.`,
        pin: true,
      },
    },
    // Recall leaves an empty call in seconds by default; this also leaves one where only notetakers
    // are left. Bots are told by name only: people who just type in the chat never count as bots.
    automatic_leave: {
      bot_detection: {
        // Recall has no switch for its activity check and fills in a default when it is left out,
        // so it is set to start a day into the call, which no call reaches.
        using_participant_events: { timeout: 600, activate_after: 86_400 },
        using_participant_names: {
          matches: ['notetaker', 'recorder', 'assistant'],
          timeout: 60,
          activate_after: 60,
        },
      },
    },
    recording_config: {
      // Zero data retention: only the real-time stream is used, so Recall keeps no media.
      retention: null,
      transcript: {
        provider: recall.transcriptProvider ?? {
          recallai_streaming: { mode: 'prioritize_low_latency', language_code: 'en' },
        },
        diarization: { use_separate_streams_when_available: true },
      },
      realtime_endpoints: [
        {
          type: 'webhook',
          url: input.webhookUrl,
          events: ['transcript.data', 'participant_events.chat_message'],
        },
      ],
    },
  })) as { id: string }

  return bot.id
}

export async function sendMeetingChat(botId: string, message: string): Promise<void> {
  await recallFetch(`/bot/${botId}/send_chat_message/`, { message: message.slice(0, 4096) })
}

export async function leaveMeeting(botId: string): Promise<void> {
  // Recall calls a bot whose call already ended "unstarted": it is out either way.
  await recallFetch(`/bot/${botId}/leave_call/`, {}, 'cannot_command_unstarted_bot')
}

export type RecallStatusChange = {
  code: string
  sub_code?: string | null
  created_at?: string | null
}

export const CALL_END_CODES = new Set([
  'call_ended',
  'done',
  'fatal',
  'analysis_done',
  'analysis_failed',
  'media_expired',
])

function parseIsoDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined
  const ms = Date.parse(value)

  return Number.isNaN(ms) ? undefined : new Date(ms)
}

/**
 * Derives when a bot entered its call and how long it stayed in-call from Recall's status_changes.
 * A bot that never reached an `in_call*` status has duration 0.
 */
export function meetingDurationFromStatusChanges(
  changes: readonly RecallStatusChange[],
  endedAtFallback?: Date,
): { joinedAt?: Date; durationSeconds: number } {
  const joinIndex = changes.findIndex(({ code }) => code.startsWith('in_call'))

  if (joinIndex < 0) return { durationSeconds: 0 }
  const joinedAt = parseIsoDate(changes[joinIndex]?.created_at)

  if (!joinedAt) return { durationSeconds: 0 }
  const endEntry = changes
    .slice(joinIndex + 1)
    .find(({ code, created_at }) => CALL_END_CODES.has(code) && Boolean(parseIsoDate(created_at)))
  const endedAt = parseIsoDate(endEntry?.created_at) ?? endedAtFallback

  if (!endedAt) return { joinedAt, durationSeconds: 0 }

  return {
    joinedAt,
    durationSeconds: Math.max(0, Math.round((endedAt.getTime() - joinedAt.getTime()) / 1000)),
  }
}

/** Whether the bot ever got into its call, its last status, and in-call duration when available. */
export async function meetingBotStatus(
  botId: string,
  endedAtFallback?: Date,
): Promise<{
  joined: boolean
  last: RecallStatusChange | undefined
  joinedAt?: Date
  durationSeconds?: number
}> {
  const bot = (await recallFetch(`/bot/${botId}/`)) as {
    status_changes?: RecallStatusChange[]
  }
  const changes = bot.status_changes ?? []
  const { joinedAt, durationSeconds } = meetingDurationFromStatusChanges(changes, endedAtFallback)

  return {
    joined: changes.some(({ code }) => code.startsWith('in_call')),
    last: changes.at(-1),
    ...(joinedAt ? { joinedAt } : {}),
    durationSeconds,
  }
}
