// Live voice calls (#7096). Desktop talks to the Gemini Live API directly with a
// short-lived token minted here, so the deployment's key never leaves the backend
// and the audio never passes through it. The token locks the model, the prompt and
// the single `ask_nuphos` tool, and expires when the call's lease ends.
//
// Time is granted in leases of at most ten minutes. A lease counts in full until
// the call ends and gives back what it did not use, so a client that vanishes is
// charged its lease. A team's use in a month is the sum of its calls that started
// in it, read from the calls themselves, with no counter beside them to drift.
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { db } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { LIVE_SOCKET, mintLiveToken } from '@/lib/voice-live-token'

import type { Collection } from 'mongodb'

const MINUTE_MS = 60_000
const LEASE_MS = 10 * MINUTE_MS

type VoiceCallDoc = {
  _id: ObjectId
  teamId: string
  userId: string
  /** The conversation the call talks to. */
  sessionId: string
  /** UTC month the call started in, `YYYY-MM`; the whole call counts in it. */
  month: string
  startedAt: Date
  /** The end of the time granted so far; the call's token expires then. */
  leaseUntil: Date
  /** Time charged to the team: each lease in full, less what the call did not use. */
  chargedMs: number
  endedAt?: Date
  /** The Live session's own usage totals, as the client reported them; for cost reports only. */
  usage?: Record<string, number>
}

const voiceCalls = (): Collection<VoiceCallDoc> => db().collection<VoiceCallDoc>('voice_calls')

export async function setupVoiceCallIndexes(): Promise<void> {
  await voiceCalls().createIndex({ teamId: 1, month: 1 }, { name: 'voice_calls_team_month' })
}

const monthOf = (at: Date) => at.toISOString().slice(0, 7)

async function monthUsedMs(teamId: string, month: string): Promise<number> {
  const [row] = await voiceCalls()
    .aggregate<{ ms: number }>([
      { $match: { teamId, month } },
      { $group: { _id: null, ms: { $sum: '$chargedMs' } } },
    ])
    .toArray()

  return row?.ms ?? 0
}

/**
 * The team's monthly limit, undefined when unlimited, and whether its plan includes
 * live voice: with a billing service, that is the minutes billing set on the team.
 */
async function teamPlan(teamId: string) {
  const team = await teams().findOne(
    { _id: new ObjectId(teamId) },
    { projection: { voiceMinutesLimit: 1 } },
  )
  const minutes = team?.voiceMinutesLimit ?? config.voice.live?.defaultMonthlyMinutes

  return {
    subscribed: !config.box.billingUrl || (team?.voiceMinutesLimit ?? 0) > 0,
    limitMs: minutes === undefined ? undefined : minutes * MINUTE_MS,
  }
}

/** Live voice on this server for this team, refused like voice input when it is not. */
async function liveFor(teamId: string) {
  const live = config.voice.live

  if (!live)
    throw new AppError(503, 'voice_unavailable', 'Live voice is not available on this server.')
  const plan = await teamPlan(teamId)

  if (!plan.subscribed)
    throw new AppError(
      402,
      'subscription_required',
      'Live voice is included with a Nuphos subscription.',
    )

  return { live, limitMs: plan.limitMs }
}

const exhausted = () =>
  new AppError(402, 'voice_minutes_exhausted', "This month's voice minutes are used up.")

/**
 * Extends the call's lease by up to ten minutes, within its own maximum length and the
 * team's minutes left, and mints a token that expires with it.
 */
async function grant(call: VoiceCallDoc, now = Date.now()) {
  const { live, limitMs } = await liveFor(call.teamId)
  const from = Math.max(call.leaseUntil.getTime(), now)
  let until = Math.min(now + LEASE_MS, call.startedAt.getTime() + live.callMaxMinutes * MINUTE_MS)

  if (until <= now)
    throw new AppError(409, 'voice_call_too_long', 'This call has reached its maximum length.')
  const usedMs = limitMs === undefined ? 0 : await monthUsedMs(call.teamId, call.month)

  if (limitMs !== undefined) until = Math.min(until, from + limitMs - usedMs)
  let grantedMs = Math.max(0, until - from)

  if (grantedMs > 0) {
    const extended = await voiceCalls().updateOne(
      { _id: call._id, leaseUntil: call.leaseUntil, endedAt: { $exists: false } },
      { $set: { leaseUntil: new Date(from + grantedMs) }, $inc: { chargedMs: grantedMs } },
    )

    if (!extended.matchedCount)
      throw new AppError(409, 'voice_call_changed', 'This call changed meanwhile. Try again.')
    // Two calls granted at once may both have counted the same minutes: give back the excess.
    const overMs =
      limitMs === undefined ? 0 : (await monthUsedMs(call.teamId, call.month)) - limitMs

    if (overMs > 0) {
      const backMs = Math.min(overMs, grantedMs)

      await voiceCalls().updateOne(
        { _id: call._id, leaseUntil: new Date(from + grantedMs) },
        { $set: { leaseUntil: new Date(from + grantedMs - backMs) }, $inc: { chargedMs: -backMs } },
      )
      grantedMs -= backMs
    }
  }
  const expiresAt = from + grantedMs

  if (expiresAt <= now) throw exhausted()

  return {
    callId: call._id.toHexString(),
    token: await mintLiveToken(live.geminiApiKey, live.model, expiresAt, now),
    websocketUrl: LIVE_SOCKET,
    /** The Live setup the client sends must name it; the token's own setup wins anyway. */
    model: `models/${live.model}`,
    expiresAt: new Date(expiresAt).toISOString(),
    /** The team's time left this month beyond this lease; null when unlimited. */
    remainingSeconds:
      limitMs === undefined ? null : Math.max(0, Math.floor((limitMs - usedMs - grantedMs) / 1000)),
  }
}

/** Starts a call with the conversation `sessionId`, which the caller must be able to reply in. */
export async function startVoiceCall(teamId: string, userId: string, sessionId: string) {
  const now = new Date()
  const call: VoiceCallDoc = {
    _id: new ObjectId(),
    teamId,
    userId,
    sessionId,
    month: monthOf(now),
    startedAt: now,
    leaseUntil: now,
    chargedMs: 0,
  }

  await voiceCalls().insertOne(call)
  // A call refused here is removed, so it never shows in the team's use.
  try {
    return await grant(call, now.getTime())
  } catch (error) {
    await voiceCalls().deleteOne({ _id: call._id })
    throw error
  }
}

async function ownCall(teamId: string, userId: string, callId: string) {
  const call = /^[\da-f]{24}$/.test(callId)
    ? await voiceCalls().findOne({ _id: new ObjectId(callId), teamId, userId })
    : null

  if (!call) throw new AppError(404, 'not_found', 'Call not found')

  return call
}

/** A new token for the next connection of a running call, which resumes the same session. */
export async function renewVoiceCall(teamId: string, userId: string, callId: string) {
  const call = await ownCall(teamId, userId, callId)

  if (call.endedAt) throw new AppError(409, 'voice_call_ended', 'This call has ended.')

  return grant(call)
}

/** Ends the call and gives back the rest of its lease; ending it again changes nothing. */
export async function endVoiceCall(
  teamId: string,
  userId: string,
  callId: string,
  usage?: Record<string, number>,
) {
  const call = await ownCall(teamId, userId, callId)
  const now = Date.now()
  const unusedMs = Math.max(0, call.leaseUntil.getTime() - now)

  if (!call.endedAt) {
    const ended = await voiceCalls().updateOne(
      { _id: call._id, leaseUntil: call.leaseUntil, endedAt: { $exists: false } },
      {
        $set: {
          endedAt: new Date(now),
          leaseUntil: new Date(Math.min(call.leaseUntil.getTime(), now)),
          ...(usage ? { usage } : {}),
        },
        $inc: { chargedMs: -unusedMs },
      },
    )

    if (!ended.matchedCount)
      throw new AppError(409, 'voice_call_changed', 'This call changed meanwhile. Try again.')
  }

  return {
    chargedSeconds: Math.round((call.endedAt ? call.chargedMs : call.chargedMs - unusedMs) / 1000),
  }
}

/** What Settings shows: this month's use against the limit, and where to change plans. */
export async function voiceUsageView(teamId: string) {
  const now = new Date()
  const { subscribed, limitMs } = await teamPlan(teamId)
  const available = config.voice.live !== undefined

  return {
    available,
    subscribed,
    usedSeconds: available ? Math.round((await monthUsedMs(teamId, monthOf(now))) / 1000) : 0,
    /** Null when unlimited. */
    limitSeconds: limitMs === undefined ? null : limitMs / 1000,
    resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1)).toISOString(),
    billingUrl: config.box.billingUrl ?? null,
  }
}
