import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { isBot } from '@/lib/agent/db/access'
import { agentConversations } from '@/lib/agent/db/shared'
import { assertCanCreateTrigger } from '@/lib/agent/trigger-access'
import { agentTriggers } from '@/lib/agent/trigger-db'
import { createTrigger } from '@/lib/agent/trigger-service/create'
import { deleteTrigger } from '@/lib/agent/trigger-service/delete'
import { updateTrigger } from '@/lib/agent/trigger-service/update'
import { composioTriggersConfigured } from '@/lib/composio-triggers'
import { AppError } from '@/lib/errors'
import { personalCredentials } from '@/models'

import type { AgentTrigger } from '@/lib/agent/trigger-db'
import type { NuphosTeamRole } from '@/lib/identity/shared'

export const GOOGLE_MEET_AUTO_JOIN_MINUTES_BEFORE_START = 2

export const GOOGLE_MEET_AUTO_JOIN_MESSAGE_TEMPLATE =
  'Upcoming Google Calendar event starting soon: {{payload}}.\n' +
  'Read the event using your Google Calendar tool (fetch by event_id and calendar_id).\n' +
  'Call meeting_join ONLY when ALL of these conditions hold:\n' +
  '1. The event is not cancelled.\n' +
  '2. The event has a Google Meet link (https://meet.google.com/...).\n' +
  '3. Your owner is the organizer (organizer.self is true) or has accepted the invite (their attendee entry has responseStatus "accepted"). Skip declined, tentative, or unresponded events.\n' +
  'When it qualifies, call meeting_join with the Google Meet URL and include the event title and agenda in brief. Otherwise do not join and note briefly why it was skipped.'

export function googleMeetAutoJoinDedupeKey(teamId: string, userId: string): string {
  return `google-meet-auto-join:${teamId}:${userId}`
}

export type GoogleMeetCalendarAccountOption = {
  id: string
  login: string
  supportsAutoJoin: boolean
  reconnectRequired: boolean
}
export type GoogleMeetBotOption = { sessionId: string; title: string; avatar?: string }
export type GoogleMeetAutoJoinState = {
  configured: boolean
  triggersConfigured: boolean
  canManage: boolean
  calendarAccounts: GoogleMeetCalendarAccountOption[]
  bots: GoogleMeetBotOption[]
  enabled: boolean
  botSessionId: string | null
  credentialId: string | null
  triggerId: string | null
  pausedReason: string | null
}
export type UpdateGoogleMeetAutoJoinInput = {
  enabled: boolean
  botSessionId?: string | null
  credentialId?: string | null
}

function triggerSummary(trigger: AgentTrigger | null, bots: GoogleMeetBotOption[]) {
  if (!trigger)
    return {
      enabled: false,
      botSessionId: null,
      credentialId: null,
      triggerId: null,
      pausedReason: null,
    }
  const activeBot =
    trigger.targetSessionId && bots.some((bot) => bot.sessionId === trigger.targetSessionId)
      ? trigger.targetSessionId
      : null

  return {
    enabled: Boolean(trigger.enabled && activeBot),
    botSessionId: activeBot,
    credentialId: trigger.composio?.credentialId ?? null,
    triggerId: trigger._id ? trigger._id.toHexString() : null,
    pausedReason:
      !trigger.enabled && trigger.executionAuthorizationError
        ? trigger.executionAuthorizationError
        : null,
  }
}

/**
 * Reads the member's Google Meet calendar auto-join state in `teamId`, derived
 * directly from their managed `google-calendar.event_starting_soon` Trigger.
 */
export async function getGoogleMeetAutoJoinState(
  teamId: string,
  userId: string,
  teamRole: NuphosTeamRole,
): Promise<GoogleMeetAutoJoinState> {
  const dedupeKey = googleMeetAutoJoinDedupeKey(teamId, userId)
  const [calendarDocs, botDocs, trigger] = await Promise.all([
    personalCredentials()
      .find(
        { userId, teamId, provider: 'google-calendar' },
        { projection: { login: 1, composioAccountId: 1, reconnectRequiredAt: 1 } },
      )
      .sort({ createdAt: 1 })
      .toArray(),
    agentConversations()
      .find(
        {
          userId,
          teamId,
          archivedAt: { $exists: false },
          kind: { $ne: 'channel' },
          avatar: { $exists: true },
        },
        { projection: { sessionId: 1, title: 1, avatar: 1 } },
      )
      .sort({ updatedAt: -1 })
      .toArray(),
    agentTriggers().findOne({ dedupeKey, userId, teamId }),
  ])

  const calendarAccounts: GoogleMeetCalendarAccountOption[] = calendarDocs.map((doc) => ({
    id: doc._id.toHexString(),
    login: doc.login,
    supportsAutoJoin: Boolean(doc.composioAccountId),
    reconnectRequired: Boolean(doc.reconnectRequiredAt),
  }))
  const bots: GoogleMeetBotOption[] = botDocs.map((doc) => ({
    sessionId: doc.sessionId,
    title: doc.title || 'Bot',
    ...(doc.avatar ? { avatar: doc.avatar } : {}),
  }))

  return {
    configured: Boolean(config.meetings.recall),
    triggersConfigured: composioTriggersConfigured(),
    canManage: teamRole !== 'VIEWER',
    calendarAccounts,
    bots,
    ...triggerSummary(trigger, bots),
  }
}

async function resolveCalendarAccount(
  userId: string,
  teamId: string,
  credentialId: string | null | undefined,
) {
  if (credentialId) {
    if (!ObjectId.isValid(credentialId)) {
      throw new AppError(400, 'invalid_request', 'credentialId is not a valid credential id')
    }
    const found = await personalCredentials().findOne({
      _id: new ObjectId(credentialId),
      userId,
      teamId,
      provider: 'google-calendar',
    })

    if (!found?.composioAccountId) {
      throw new AppError(
        400,
        'composio_credential_required',
        'Connect a Google Calendar account that supports event triggers first',
      )
    }

    return found
  }

  const connected = await personalCredentials()
    .find({ userId, teamId, provider: 'google-calendar', composioAccountId: { $exists: true } })
    .limit(2)
    .toArray()
  const [first] = connected

  if (!first) {
    throw new AppError(
      400,
      'composio_credential_required',
      'Connect your Google Calendar as a Personal Credential first',
    )
  }
  if (connected.length > 1) {
    throw new AppError(
      400,
      'composio_credential_ambiguous',
      'Several Google Calendar accounts are connected; pick which one to watch',
    )
  }

  return first
}

async function assertOwnedActiveBot(
  userId: string,
  teamId: string,
  rawSessionId: string | null | undefined,
) {
  const botSessionId = rawSessionId?.trim()

  if (!botSessionId) {
    throw new AppError(400, 'invalid_request', 'Choose a Bot to join your meetings')
  }
  const bot = await agentConversations().findOne(
    { sessionId: botSessionId, userId, teamId, archivedAt: { $exists: false } },
    { projection: { sessionId: 1, kind: 1, avatar: 1 } },
  )

  if (!bot || !isBot(bot))
    throw new AppError(400, 'composio_trigger_bot_only', 'Choose an active Bot that you own')

  return botSessionId
}

function sameAutoJoinBinding(
  existing: AgentTrigger | null,
  botSessionId: string,
  credentialId: string,
  connectedAccountId: string | undefined,
): boolean {
  return (
    existing?.targetSessionId === botSessionId &&
    existing.composio?.credentialId === credentialId &&
    existing.composio.connectedAccountId === connectedAccountId
  )
}

/**
 * Enables, updates, or disables the member's calendar auto-join by maintaining a
 * single managed `google-calendar.event_starting_soon` Trigger (reusing Composio
 * trigger instance sharing so manual calendar Triggers stay untouched).
 */
export async function updateGoogleMeetAutoJoin(
  actor: { userId: string; teamId: string; teamRole: NuphosTeamRole; client?: string },
  input: UpdateGoogleMeetAutoJoinInput,
): Promise<GoogleMeetAutoJoinState> {
  if (!config.meetings.recall) {
    throw new AppError(503, 'meetings_not_configured', 'Meetings are not set up on this server')
  }
  const callerCtx = {
    userId: actor.userId,
    teamId: actor.teamId,
    source: 'user' as const,
    credentialMode: 'all' as const,
    ...(actor.client ? { client: actor.client } : {}),
  }

  await assertCanCreateTrigger(callerCtx)
  const dedupeKey = googleMeetAutoJoinDedupeKey(actor.teamId, actor.userId)
  const existing = await agentTriggers().findOne({
    dedupeKey,
    userId: actor.userId,
    teamId: actor.teamId,
  })
  const existingId = existing?._id ? existing._id.toHexString() : undefined

  if (!input.enabled) {
    if (existingId) await deleteTrigger(existingId, callerCtx)

    return getGoogleMeetAutoJoinState(actor.teamId, actor.userId, actor.teamRole)
  }
  if (!composioTriggersConfigured()) {
    throw new AppError(
      503,
      'composio_triggers_unavailable',
      'Calendar triggers are not set up on this Nuphos server',
    )
  }

  const botSessionId = await assertOwnedActiveBot(actor.userId, actor.teamId, input.botSessionId)
  const calendar = await resolveCalendarAccount(actor.userId, actor.teamId, input.credentialId)
  const credentialId = calendar._id.toHexString()

  if (
    existingId &&
    sameAutoJoinBinding(existing, botSessionId, credentialId, calendar.composioAccountId)
  ) {
    if (!existing?.enabled) await updateTrigger(existingId, { enabled: true }, callerCtx)

    return getGoogleMeetAutoJoinState(actor.teamId, actor.userId, actor.teamRole)
  }
  if (existingId) await deleteTrigger(existingId, callerCtx)

  await createTrigger(
    {
      name: 'Google Meet auto-join',
      triggerType: 'composio',
      targetSessionId: botSessionId,
      messageTemplate: GOOGLE_MEET_AUTO_JOIN_MESSAGE_TEMPLATE,
      dedupeKey,
      enabled: true,
      minIntervalSeconds: 0,
      composio: {
        event: 'google-calendar.event_starting_soon',
        credentialId,
        config: { minutesBeforeStart: GOOGLE_MEET_AUTO_JOIN_MINUTES_BEFORE_START },
      },
    },
    callerCtx,
  )

  return getGoogleMeetAutoJoinState(actor.teamId, actor.userId, actor.teamRole)
}
