import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { agentConversations } from '@/lib/agent/db/shared'
import { teams } from '@/lib/identity/shared'

import type { MeetingMinutesUsage } from '@/lib/managed-connector-types'

const periodOf = (now: Date) => now.toISOString().slice(0, 7)

function monthStartOf(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

function resetsAt(period: string): Date {
  // The 1-based month of `YYYY-MM` is, as a 0-based month, the next one.
  return new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1))
}

export type ConversationMeeting = {
  botId: string
  botName: string
  url: string
  joinedAt?: Date
  endedAt?: Date
  durationSeconds?: number
}

type StoredMeeting = {
  botId: string
  joinedAt?: Date
  endedAt?: Date
  durationSeconds?: number
}

/**
 * Duration in seconds for one meeting record. Never falls back to the conversation's
 * createdAt: only explicit `durationSeconds` or `endedAt - joinedAt` count.
 */
export function meetingDurationSeconds(meeting: StoredMeeting | undefined): number {
  if (!meeting) return 0
  if (
    typeof meeting.durationSeconds === 'number' &&
    Number.isFinite(meeting.durationSeconds) &&
    meeting.durationSeconds > 0
  ) {
    return Math.round(meeting.durationSeconds)
  }
  if (meeting.joinedAt instanceof Date && meeting.endedAt instanceof Date) {
    return Math.max(0, Math.round((meeting.endedAt.getTime() - meeting.joinedAt.getTime()) / 1000))
  }

  return 0
}

/**
 * The team's optional monthly meeting minutes cap; 0 means uncapped (metered display only).
 */
export async function meetingsMonthlyBudgetMinutes(teamId: string): Promise<number> {
  const defaultCap = config.meetings.recall?.defaultMonthlyIncludedMinutes ?? 0

  if (!ObjectId.isValid(teamId)) return defaultCap
  const team = await teams().findOne(
    { _id: new ObjectId(teamId) },
    { projection: { meetingsMonthlyIncludedMinutes: 1 } },
  )

  return Math.max(0, Math.floor(team?.meetingsMonthlyIncludedMinutes ?? defaultCap))
}

/**
 * Current UTC month's meeting minutes used across all Recall.ai calls for `teamId`.
 * Uses the existing `{ teamId, lastActiveAt }` index on `agent_conversations`.
 */
export async function meetingUsage(teamId: string, now = new Date()): Promise<MeetingMinutesUsage> {
  const period = periodOf(now)
  const monthStart = monthStartOf(now)
  const [includedMinutes, rows] = await Promise.all([
    meetingsMonthlyBudgetMinutes(teamId),
    agentConversations()
      .find(
        {
          teamId,
          lastActiveAt: { $gte: monthStart },
          createdAt: { $gte: monthStart },
          'meeting.botId': { $exists: true },
        },
        { projection: { meeting: 1 } },
      )
      .toArray(),
  ])
  const totalSeconds = rows.reduce((sum, row) => sum + meetingDurationSeconds(row.meeting), 0)
  const usedMinutes = totalSeconds <= 0 ? 0 : Math.ceil(totalSeconds / 60)

  return {
    period,
    usedMinutes,
    ...(includedMinutes > 0 ? { includedMinutes } : {}),
    resetsAt: resetsAt(period).toISOString(),
  }
}

/** Throws if the team has a configured monthly minutes cap and has reached it. */
export async function assertWithinMonthlyMeetingQuota(
  teamId: string,
  now = new Date(),
): Promise<void> {
  const usage = await meetingUsage(teamId, now)

  if (
    usage.includedMinutes !== undefined &&
    usage.includedMinutes > 0 &&
    usage.usedMinutes >= usage.includedMinutes
  ) {
    throw new Error(
      `This team has used its included ${String(usage.includedMinutes)} meeting minutes for ${usage.period}. It resets on ${usage.resetsAt.slice(0, 10)} UTC.`,
    )
  }
}
