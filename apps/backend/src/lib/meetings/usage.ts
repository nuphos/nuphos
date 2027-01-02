import { agentConversations } from '@/lib/agent/db/shared'
import { assertEntitled, entitlement } from '@/lib/entitlements'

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
 * Current UTC month's meeting minutes, rounded up, across all Recall.ai calls for `teamId`.
 * Uses the existing `{ teamId, lastActiveAt }` index on `agent_conversations`.
 */
async function monthUsedMinutes(teamId: string, now: Date): Promise<number> {
  const monthStart = monthStartOf(now)
  const rows = await agentConversations()
    .find(
      {
        teamId,
        lastActiveAt: { $gte: monthStart },
        createdAt: { $gte: monthStart },
        'meeting.botId': { $exists: true },
      },
      { projection: { meeting: 1 } },
    )
    .toArray()

  return Math.ceil(rows.reduce((sum, row) => sum + meetingDurationSeconds(row.meeting), 0) / 60)
}

/** This month's meeting minutes, and the limit where the team has one. */
export async function meetingUsage(teamId: string, now = new Date()): Promise<MeetingMinutesUsage> {
  const period = periodOf(now)
  const usedMinutes = await monthUsedMinutes(teamId, now)
  const { limitSeconds } = await entitlement(teamId, 'meetings', usedMinutes * 60)

  return {
    period,
    usedMinutes,
    ...(limitSeconds === undefined ? {} : { includedMinutes: Math.floor(limitSeconds / 60) }),
    resetsAt: resetsAt(period).toISOString(),
  }
}

/** Throws when the team may not send another bot into a meeting this month. */
export async function assertMayJoinMeetings(teamId: string, now = new Date()): Promise<void> {
  await assertEntitled(teamId, 'meetings', (await monthUsedMinutes(teamId, now)) * 60)
}
