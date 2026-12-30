import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { nextCronRuns } from '@/lib/cron'
import { cutTitle, isEnvelope } from '@/lib/identity/encryption'

import { agentConversations, getReadableConversation } from './db'
import { isBot } from './db/access'
import { attentionInputRequests } from './db/pending-decision'
import { reminders } from './reminders'
import { getLocalActiveAgentRun } from './run-admission'
import { getActiveAgentRunForSession } from './run-store'
import { todos } from './todos'
import { getTrigger } from './trigger-service/read'
import { triggerScheduleDescription } from './trigger-service/schedule-description'

import type { AgentConversation } from './db'

/**
 * A live object a message points to: a Task's note, a Trigger, an Inbox card, or
 * a Bot or Task. A post stores it as a `{ type: 'entity-ref', kind, id }` part, and
 * text names one as `nuphos://<kind>/<id>`; either way the viewer's client asks
 * resolve what it is now.
 */
export const ENTITY_REF_KINDS = ['todo', 'trigger', 'decision', 'thread'] as const

export const entityRef = z
  .object({ kind: z.enum(ENTITY_REF_KINDS), id: z.string().trim().min(1).max(100) })
  .strict()

export type EntityRef = z.infer<typeof entityRef>

/** The part a post stores for each ref. */
export const entityRefPart = (ref: EntityRef) => ({ type: 'entity-ref' as const, ...ref })

type Viewer = { userId: string; teamId: string }
type Resolved = EntityRef & Record<string, unknown>

const TITLE_MAX = 120
const title = (text: string) =>
  cutTitle(text, TITLE_MAX, (long) => `${long.slice(0, TITLE_MAX - 1)}…`)

/**
 * What each ref is now, for this viewer, once each in the order asked. Missing,
 * forbidden and another team's read the same, `accessible: false`, so a ref says
 * nothing about what the viewer may not see.
 */
export async function resolveEntityRefs(asked: EntityRef[], viewer: Viewer): Promise<Resolved[]> {
  const refs = [...new Map(asked.map((ref) => [`${ref.kind}:${ref.id}`, ref])).values()]
  const of = (kind: EntityRef['kind']) => refs.filter((ref) => ref.kind === kind).map((r) => r.id)
  const each = async (
    kind: EntityRef['kind'],
    resolve: (id: string, viewer: Viewer) => Promise<Resolved | null>,
  ) => (await Promise.all(of(kind).map((id) => resolve(id, viewer)))).filter((one) => one !== null)
  const resolved = await Promise.all([
    resolveTodos(of('todo'), viewer),
    resolveDecisions(of('decision'), viewer),
    each('trigger', resolveTrigger),
    each('thread', resolveThread),
  ])
  const found = new Map(resolved.flat().map((one) => [`${one.kind}:${one.id}`, one]))

  return refs.map(
    (ref) =>
      found.get(`${ref.kind}:${ref.id}`) ?? { kind: ref.kind, id: ref.id, accessible: false },
  )
}

/** A note is its writer's (the Task owner's) alone. Its dueAt is its alarm's. */
async function resolveTodos(ids: string[], viewer: Viewer): Promise<Resolved[]> {
  const valid = ids.filter((id) => ObjectId.isValid(id) && id.length === 24)

  if (valid.length === 0) return []
  const rows = await todos()
    .find({ _id: { $in: valid.map((id) => new ObjectId(id)) }, ...viewer })
    .toArray()
  const alarms = await reminders()
    .find(
      { ...viewer, dedupeKey: { $in: rows.map((row) => `todo-${row._id.toHexString()}`) } },
      { projection: { dedupeKey: 1, dueAt: 1 } },
    )
    .toArray()
  const dueAt = new Map(alarms.map((alarm) => [alarm.dedupeKey, alarm.dueAt]))

  return rows.map((row) => {
    const id = row._id.toHexString()
    const due = !row.doneAt && dueAt.get(`todo-${id}`)

    return {
      kind: 'todo',
      id,
      accessible: true,
      // The apps show this as it comes, and do not open a sealed one yet.
      title: isEnvelope(row.title) ? 'Note' : title(row.title),
      status: row.doneAt ? 'done' : 'open',
      ...(due ? { dueAt: due.toISOString() } : {}),
      ...(row.doneAt ? { doneAt: row.doneAt.toISOString() } : {}),
      target: { sessionId: row.taskId },
    }
  })
}

/** An Inbox card is its owner's alone, open or among the latest closed. */
async function resolveDecisions(ids: string[], viewer: Viewer): Promise<Resolved[]> {
  if (ids.length === 0) return []
  const rows = await agentConversations()
    .find(
      {
        ...viewer,
        $or: [{ 'inputRequests.id': { $in: ids } }, { 'closedInputRequests.id': { $in: ids } }],
      },
      { projection: { sessionId: 1, inputRequests: 1, closedInputRequests: 1 } },
    )
    .toArray()
  const now = Date.now()

  return rows.flatMap((row) =>
    [
      ...(row.inputRequests ?? [])
        .filter((request) => ids.includes(request.id))
        .map((request) => ({
          id: request.id,
          question: request.question,
          status:
            request.snoozedUntil && request.snoozedUntil.getTime() > now ? 'snoozed' : 'pending',
        })),
      ...(row.closedInputRequests ?? [])
        .filter((request) => ids.includes(request.id))
        .map((request) => ({
          id: request.id,
          question: request.question,
          status: request.outcome,
        })),
    ].map((request) => ({
      kind: 'decision',
      id: request.id,
      accessible: true,
      title: title(request.question),
      status: request.status,
      target: { sessionId: row.sessionId },
    })),
  )
}

/** A Trigger reads as its detail page does: to whoever may read the Task it belongs to. */
async function resolveTrigger(id: string, viewer: Viewer): Promise<Resolved | null> {
  const trigger = await getTrigger(id, viewer).catch(() => null)

  if (!trigger) return null
  const expired = Boolean(trigger.expiresAt && trigger.expiresAt.getTime() <= Date.now())
  const live = trigger.enabled && !expired
  const nextRunAt =
    live && trigger.triggerType === 'cron' && trigger.cronExpression
      ? nextCronRuns(trigger.cronExpression, 1, trigger.timeZone)[0]
      : undefined

  return {
    kind: 'trigger',
    id,
    accessible: true,
    title: title(trigger.name),
    status: live ? 'active' : expired ? 'expired' : 'paused',
    scheduleLabel: triggerScheduleDescription(trigger),
    ...(nextRunAt ? { nextRunAt } : {}),
    // The Bot or Task it runs in, whose details list it.
    target: trigger.targetSessionId ? { sessionId: trigger.targetSessionId } : {},
  }
}

/** A Bot or Task reads as its conversation does: to whoever may open it. */
async function resolveThread(id: string, viewer: Viewer): Promise<Resolved | null> {
  const conversation = await getReadableConversation(id, viewer.userId, viewer.teamId).catch(
    () => null,
  )

  if (conversation?.teamId !== viewer.teamId) return publicBotName(id, viewer)

  return {
    kind: 'thread',
    id,
    accessible: true,
    title: title(conversation.title || 'Untitled'),
    status: await threadStatus(conversation),
    // A Bot shows its face, a Task its runtime's.
    bot: isBot(conversation),
    ...(conversation.agentRuntime ? { agentRuntime: conversation.agentRuntime } : {}),
    target: { sessionId: id },
  }
}

/**
 * A teammate's public Bot the viewer may not open, such as the one a Bot-to-Bot chat reached:
 * still unavailable, but named, since the team directory already shows the name to everyone.
 */
async function publicBotName(id: string, viewer: Viewer): Promise<Resolved | null> {
  const bot = await agentConversations().findOne(
    {
      sessionId: id,
      teamId: viewer.teamId,
      public: true,
      archivedAt: { $exists: false },
      kind: { $ne: 'channel' },
      avatar: { $exists: true },
    },
    { projection: { title: 1 } },
  )

  return bot
    ? { kind: 'thread', id, accessible: false, bot: true, name: title(bot.title || 'Untitled') }
    : null
}

async function threadStatus(conversation: AgentConversation) {
  if (conversation.archivedAt) return 'archived'
  if (attentionInputRequests(conversation).length > 0) return 'waiting'
  const { userId, sessionId } = conversation
  const run =
    getLocalActiveAgentRun(userId, sessionId) ??
    (await getActiveAgentRunForSession(userId, sessionId).catch(() => null))

  return run ? 'running' : 'idle'
}
