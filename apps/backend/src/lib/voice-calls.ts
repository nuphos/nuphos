// Live voice calls (#7096). The app talks to the Gemini Live API directly with a
// short-lived token minted here, so the deployment's key never leaves the backend
// and the audio never passes through it. The token locks the model, the prompt and
// the single `ask_nuphos` tool, and expires when the call's lease ends.
//
// Time is granted in leases of at most five minutes, each charged in full when its
// token is minted: a token can't be revoked, so ending a call early gives nothing
// back. A team's use in a month is the sum of its calls that started in it, read
// from the calls themselves, with no counter beside them to drift.
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { db } from '@/lib/db'
import { assertEntitled, entitlement } from '@/lib/entitlements'
import { AppError } from '@/lib/errors'
import { LIVE_SOCKET, mintLiveToken } from '@/lib/voice-live-token'

import type { Collection } from 'mongodb'

const MINUTE_MS = 60_000
const LEASE_MS = 5 * MINUTE_MS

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
  /** Time charged to the team: all the time each of its tokens is valid. */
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
 * A token for the next stretch of the call: up to five minutes from now, within the
 * call's own maximum length. A token can't be revoked, so it is charged for all the time
 * it is valid, even where it overlaps the last one, and a renewal that would not extend
 * the call is refused before one is minted.
 */
async function grant(call: VoiceCallDoc, now = Date.now()) {
  const live = config.voice.live

  if (!live)
    throw new AppError(503, 'voice_unavailable', 'Live voice is not available on this server.')
  const expiresAt = Math.min(
    now + LEASE_MS,
    call.startedAt.getTime() + live.callMaxMinutes * MINUTE_MS,
  )

  if (expiresAt <= Math.max(call.leaseUntil.getTime(), now))
    throw new AppError(409, 'voice_call_too_long', 'This call has reached its maximum length.')
  const chargedMs = expiresAt - now
  const extended = await voiceCalls().updateOne(
    { _id: call._id, leaseUntil: call.leaseUntil, endedAt: { $exists: false } },
    { $set: { leaseUntil: new Date(expiresAt) }, $inc: { chargedMs } },
  )

  if (!extended.matchedCount)
    throw new AppError(409, 'voice_call_changed', 'This call changed meanwhile. Try again.')
  try {
    // Asked once this stretch is charged, so calls granted at the same moment see each other.
    const usedMs = await monthUsedMs(call.teamId, call.month)
    const { limitSeconds } = await assertEntitled(
      call.teamId,
      'live-voice',
      (usedMs - chargedMs) / 1000,
    )

    return {
      callId: call._id.toHexString(),
      token: await mintLiveToken(live.geminiApiKey, live.model, expiresAt, now),
      websocketUrl: LIVE_SOCKET,
      /** The Live setup the client sends must name it; the token's own setup wins anyway. */
      model: `models/${live.model}`,
      expiresAt: new Date(expiresAt).toISOString(),
      /** The team's time left this month beyond this token; null when unlimited. */
      remainingSeconds:
        limitSeconds === undefined ? null : Math.max(0, Math.floor(limitSeconds - usedMs / 1000)),
    }
  } catch (error) {
    // No token, no charge.
    await voiceCalls().updateOne(
      { _id: call._id, leaseUntil: new Date(expiresAt) },
      { $set: { leaseUntil: call.leaseUntil }, $inc: { chargedMs: -chargedMs } },
    )
    throw error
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

/** Ends the call, which keeps its charge; ending it again changes nothing. */
export async function endVoiceCall(
  teamId: string,
  userId: string,
  callId: string,
  usage?: Record<string, number>,
) {
  const call = await ownCall(teamId, userId, callId)

  if (!call.endedAt) {
    const ended = await voiceCalls().updateOne(
      { _id: call._id, leaseUntil: call.leaseUntil, endedAt: { $exists: false } },
      { $set: { endedAt: new Date(), ...(usage ? { usage } : {}) } },
    )

    if (!ended.matchedCount)
      throw new AppError(409, 'voice_call_changed', 'This call changed meanwhile. Try again.')
  }

  return { chargedSeconds: Math.round(call.chargedMs / 1000) }
}

/** What Settings shows: this month's use against the limit, and where to change plans. */
export async function voiceUsageView(teamId: string) {
  const now = new Date()
  const available = config.voice.live !== undefined
  const usedSeconds = available ? Math.round((await monthUsedMs(teamId, monthOf(now))) / 1000) : 0
  const answer = await entitlement(teamId, 'live-voice', usedSeconds)

  return {
    available,
    subscribed: answer.allowed || answer.code !== 'subscription_required',
    usedSeconds,
    /** Null when unlimited. */
    limitSeconds: answer.limitSeconds ?? null,
    resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1)).toISOString(),
    billingUrl: config.box.billingUrl ?? null,
  }
}
