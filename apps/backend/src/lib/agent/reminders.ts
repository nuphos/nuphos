import { ObjectId } from 'mongodb'

import { db } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import { plaintextRefused } from '@/lib/team-encryption'

import { getConversationBySessionId } from './db'
import { isTimeZone, parseDueAt } from './reminder-time'

export type ReminderStatus =
  'pending' | 'dispatched' | 'delivered' | 'failed' | 'unconfirmed' | 'cancelled'

/**
 * `text` is written for its owner to read. `task` is work a Bot must carry out and confirm.
 * `alarm` only wakes a Bot with a turn: handing it over is all that is asked, nothing to confirm.
 */
export type ReminderKind = 'text' | 'task' | 'alarm'

/**
 * One occurrence of a one-time reminder. `_id` is its stable identity: the transcript message
 * id derives from it, so every attempt writes the same message.
 */
export type Reminder = {
  _id: ObjectId
  userId: string
  teamId: string
  /** The conversation the reminder is saved into. */
  sessionId: string
  text: string
  dueAt: Date
  timeZone: string
  /** Absent on a plain reminder. */
  kind?: ReminderKind
  /** Who scheduled a task: its owner, or the conversation itself with its own token. */
  createdBy?: 'owner' | 'conversation'
  status: ReminderStatus
  /** When a `task` was accepted by its conversation. It is never dispatched again. */
  dispatchedAt?: Date
  /** Attempts claimed so far, including one a crash cut short. */
  attempts: number
  /** Due time, then the end of a claim or backoff: the earliest the next attempt may start. */
  nextAttemptAt: Date
  /** Idempotency key of the create call, so a retried create does not make a second reminder. */
  dedupeKey?: string
  lastError?: string
  /** Set once the reminder is saved where its owner reads it. Nothing else sets it. */
  ackedAt?: Date
  failedAt?: Date
  failureReason?: string
  /** Set once the owner's failure notice is in their conversation. */
  noticedAt?: Date
  noticeClaimUntil?: Date
  createdAt: Date
}

export const reminders = () => db().collection<Reminder>('agent_reminders')

export async function setupReminderIndexes(): Promise<void> {
  await reminders().createIndex(
    { status: 1, nextAttemptAt: 1 },
    { name: 'reminder_status_next_attempt' },
  )
  await reminders().createIndex({ userId: 1, createdAt: -1 }, { name: 'reminder_user_created' })
  await reminders().createIndex(
    { userId: 1, dedupeKey: 1 },
    {
      name: 'reminder_user_dedupe',
      unique: true,
      partialFilterExpression: { dedupeKey: { $type: 'string' } },
    },
  )
  // Alarms a to-do note made before `alarm` existed were `task`s nobody confirms: wake the
  // ones still due, and settle the ones that rang, so no old alarm is reported as unconfirmed.
  const oldAlarm = { kind: 'task' as const, dedupeKey: { $regex: '^todo-' } }

  await reminders().updateMany({ ...oldAlarm, status: 'pending' }, { $set: { kind: 'alarm' } })
  await reminders().updateMany(
    { ...oldAlarm, status: { $in: ['dispatched', 'unconfirmed'] } },
    {
      $set: { kind: 'alarm', status: 'delivered', ackedAt: new Date() },
      $unset: { failureReason: '', failedAt: '' },
    },
  )
}

const MAX_TEXT = 2000

type CreateReminder = {
  userId: string
  teamId?: string
  /** Omit it when `callerSessionId` is set: the conversation is the caller's own. */
  sessionId?: string
  text: string
  dueAt: string
  timeZone?: string
  dedupeKey?: string
  kind?: ReminderKind
  /** The authenticated conversation when an agent is the caller. It may only act on itself. */
  callerSessionId?: string
}

/**
 * Who is asking: the owner, narrowed to one team when the request is for one,
 * and to one conversation when an agent conversation is.
 */
export type ReminderScope = { userId: string; teamId?: string; sessionId?: string }

/** The conversation must be the caller's own, in a team they belong to. */
export async function ownConversation(userId: string, sessionId: string, teamId?: string) {
  const conversation = await getConversationBySessionId(sessionId)

  if (
    !conversation ||
    conversation.external ||
    conversation.userId !== userId ||
    !conversation.teamId ||
    (teamId && conversation.teamId !== teamId) ||
    conversation.archivedAt ||
    !(await getTeamMembership(userId, conversation.teamId))
  )
    return null

  return { ...conversation, teamId: conversation.teamId }
}

export async function createReminder(
  input: CreateReminder,
  now = new Date(),
): Promise<{ reminder: Reminder; created: boolean }> {
  const text = input.text.trim()

  if (!text || text.length > MAX_TEXT)
    throw new AppError(400, 'invalid_request', `text must be 1-${String(MAX_TEXT)} characters`)
  if (input.timeZone && !isTimeZone(input.timeZone))
    throw new AppError(400, 'invalid_request', 'timeZone must be an IANA time zone name')
  const dueAt = parseDueAt(input.dueAt, input.timeZone)

  if (!dueAt)
    throw new AppError(
      400,
      'invalid_request',
      'dueAt must be an ISO time with Z or an offset, or a local time (2026-11-21T09:00) with timeZone',
    )
  if (dueAt.getTime() <= now.getTime())
    throw new AppError(400, 'invalid_request', 'dueAt must be in the future')
  const sessionId = input.callerSessionId ?? input.sessionId

  if (!sessionId) throw new AppError(400, 'invalid_request', 'sessionId is required')
  if (input.sessionId && input.sessionId !== sessionId)
    throw new AppError(
      403,
      'reminder_session_out_of_scope',
      'A conversation can only set reminders in itself',
    )
  const conversation = await ownConversation(input.userId, sessionId, input.teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  // An alarm's words are the server's own.
  if (input.kind !== 'alarm' && (await plaintextRefused(conversation.teamId, text)))
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'This team is end-to-end encrypted, so it stores no reminder in words. An agent can add a note with a dueAt through its todos tool instead.',
    )
  const reminder: Reminder = {
    _id: new ObjectId(),
    userId: input.userId,
    teamId: conversation.teamId,
    sessionId,
    text,
    dueAt,
    timeZone: input.timeZone ?? 'UTC',
    ...(input.kind === 'task' || input.kind === 'alarm'
      ? {
          kind: input.kind,
          createdBy: input.callerSessionId ? ('conversation' as const) : ('owner' as const),
        }
      : {}),
    status: 'pending',
    attempts: 0,
    nextAttemptAt: dueAt,
    ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
    createdAt: now,
  }

  try {
    await reminders().insertOne(reminder)

    return { reminder, created: true }
  } catch (error) {
    return { reminder: await retriedReminder(error, input, reminder), created: false }
  }
}

/**
 * The reminder an earlier create with the same `dedupeKey` made, when this
 * insert hit it. The key is unique per person, but a retry only ever means the
 * same conversation's own reminder: one of another conversation or team is
 * never returned, and the key answers 409 instead.
 */
async function retriedReminder(
  error: unknown,
  input: CreateReminder,
  attempted: Reminder,
): Promise<Reminder> {
  if (!input.dedupeKey || (error as { code?: unknown }).code !== 11000) throw error
  const existing = await reminders().findOne({
    userId: input.userId,
    dedupeKey: input.dedupeKey,
    teamId: attempted.teamId,
    sessionId: attempted.sessionId,
  })

  if (!existing)
    throw new AppError(
      409,
      'reminder_dedupe_conflict',
      'That dedupeKey is already used by another reminder; choose another one',
    )

  return existing
}

export async function listReminders(
  scope: ReminderScope,
  filter: { teamId?: string; sessionId?: string; status?: ReminderStatus },
): Promise<Reminder[]> {
  return reminders()
    .find({
      userId: scope.userId,
      ...(scope.teamId || filter.teamId ? { teamId: scope.teamId ?? filter.teamId } : {}),
      // An agent conversation sees only its own, whatever it asks for.
      ...(scope.sessionId
        ? { sessionId: scope.sessionId }
        : filter.sessionId
          ? { sessionId: filter.sessionId }
          : {}),
      ...(filter.status ? { status: filter.status } : {}),
    })
    .sort({ dueAt: -1 })
    .limit(200)
    .toArray()
}

export async function getReminder(scope: ReminderScope, id: string): Promise<Reminder> {
  const found = ObjectId.isValid(id)
    ? await reminders().findOne({
        _id: new ObjectId(id),
        userId: scope.userId,
        ...(scope.teamId ? { teamId: scope.teamId } : {}),
        ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
      })
    : null

  if (!found) throw new AppError(404, 'not_found', 'Reminder not found')

  return found
}

/** Only a reminder no delivery attempt has claimed yet can be cancelled, so cancelling never races a write. */
export async function cancelReminder(scope: ReminderScope, id: string): Promise<Reminder> {
  const existing = await getReminder(scope, id)
  const cancelled = await reminders().findOneAndUpdate(
    { _id: existing._id, userId: scope.userId, status: 'pending', attempts: 0 },
    { $set: { status: 'cancelled' } },
    { returnDocument: 'after' },
  )

  if (!cancelled)
    throw new AppError(409, 'reminder_not_cancellable', `Reminder is ${existing.status}`)

  return cancelled
}
