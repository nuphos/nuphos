import { createHash } from 'node:crypto'

import { db } from '@/lib/db'
import { getTeamMembership } from '@/lib/identity'
import { redactTokenShapesIn } from '@/lib/secrets/scan-value'
import { mapStrings, shownTitle } from '@/lib/secrets/shown-text'
import { queueWebhookEvents } from '@/lib/webhooks/store'

import { getConversationBySessionId } from './db'
import { agentConversations } from './db/shared'
import { enqueueTaskReport } from './thread-queue'

// No 'working': each report wakes the parent for a turn, and "still working" gives it nothing to do.
export const TASK_STATUSES = ['waiting', 'ready', 'blocked', 'failed', 'done'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export type TaskReport = {
  _id: string
  userId: string
  teamId: string
  sessionId: string
  parentSessionId: string
  reportId: string
  status: TaskStatus
  summary: string
  /** The caller's own structured fields, passed through unread. */
  data?: Record<string, unknown>
  createdAt: Date
  enqueuedAt?: Date
  deliveryError?: string
  deliveredAt?: Date
  droppedAt?: Date
}

export const taskReports = () => db().collection<TaskReport>('agent_task_reports')

export function taskReportDelivery(
  report: Pick<TaskReport, 'deliveredAt' | 'droppedAt' | 'deliveryError'>,
) {
  if (report.deliveredAt) return 'delivered'
  if (report.droppedAt) return 'dropped'
  if (report.deliveryError) return 'failed'

  return 'queued'
}

/** Stable per worker and report id, including across retries and backend restarts. */
export function taskReportKey(userId: string, teamId: string, sessionId: string, reportId: string) {
  return createHash('sha256')
    .update(JSON.stringify([userId, teamId, sessionId, reportId]))
    .digest('hex')
}

type ReportFields = Pick<TaskReport, 'status' | 'summary' | 'data'>

const REUSED_ID = 'A report id cannot be reused for a different report. Use a new id.'
const sameReport = (saved: ReportFields, report: ReportFields) =>
  saved.status === report.status &&
  saved.summary === report.summary &&
  JSON.stringify(saved.data) === JSON.stringify(report.data)

/** No parent to wake: the report reaches only its session's webhook, once per report id. */
async function recordSessionReport(
  userId: string,
  teamId: string,
  sessionId: string,
  id: string,
  report: Pick<TaskReport, 'reportId' | 'status' | 'summary' | 'data'>,
) {
  const recorded = await agentConversations().updateOne(
    { sessionId, userId, teamId, 'taskReport.id': { $ne: id } },
    {
      $set: {
        taskReport: {
          id,
          status: report.status,
          summary: report.summary,
          ...(report.data ? { data: report.data } : {}),
          at: new Date(),
        },
      },
    },
  )

  if (recorded.matchedCount) queueWebhookEvents(sessionId, 'task.reported')
  else {
    const latest = await agentConversations().findOne(
      { sessionId, userId, teamId },
      { projection: { taskReport: 1 } },
    )

    if (latest?.taskReport?.id === id && !sameReport(latest.taskReport, report))
      throw new Error(REUSED_ID)
  }

  return { report_id: report.reportId, status: report.status, delivery: 'recorded' }
}

/** Each string on its own, then together with the name of its field, as saved messages are. */
const shownData = async (data: Record<string, unknown>) =>
  redactTokenShapesIn((await mapStrings(data, shownTitle)) as Record<string, unknown>, true)

export async function reportTask(
  userId: string,
  teamId: string,
  sessionId: string,
  sent: Pick<TaskReport, 'reportId' | 'status' | 'summary' | 'data'>,
) {
  // Masked before anything is stored, since every later reader takes the stored copy.
  // `shownTitle` leaves text an encrypted team sealed as it is.
  const report = {
    ...sent,
    summary: await shownTitle(sent.summary),
    ...(sent.data && { data: await shownData(sent.data) }),
  }
  const child = await getConversationBySessionId(sessionId)
  const parent = child?.parentSessionId
    ? await getConversationBySessionId(child.parentSessionId)
    : null

  if (
    !child ||
    (child.parentSessionId && !parent) ||
    child.userId !== userId ||
    (parent && parent.userId !== userId) ||
    child.teamId !== teamId ||
    (parent && parent.teamId !== teamId) ||
    child.kind === 'channel' ||
    parent?.kind === 'channel' ||
    child.archivedAt ||
    parent?.archivedAt ||
    !(await getTeamMembership(userId, teamId))
  )
    throw new Error('Report only from an active session owned by you in this team.')

  const id = taskReportKey(userId, teamId, sessionId, report.reportId)

  if (!parent) return recordSessionReport(userId, teamId, sessionId, id, report)
  const entry: TaskReport = {
    _id: id,
    userId,
    teamId,
    sessionId,
    parentSessionId: parent.sessionId,
    ...report,
    createdAt: new Date(),
  }

  await taskReports().updateOne({ _id: id }, { $setOnInsert: entry }, { upsert: true })
  const saved = await taskReports().findOne({ _id: id })

  if (!saved || saved.parentSessionId !== parent.sessionId || !sameReport(saved, report))
    throw new Error(REUSED_ID)

  // An old report retried later must not replace the worker's newer state.
  await agentConversations().updateOne(
    {
      sessionId,
      userId,
      teamId,
      parentSessionId: parent.sessionId,
      $or: [
        { 'taskReport.at': { $exists: false } },
        { 'taskReport.at': { $lte: saved.createdAt } },
      ],
    },
    {
      $set: {
        taskReport: {
          id,
          status: saved.status,
          summary: saved.summary,
          ...(saved.data ? { data: saved.data } : {}),
          at: saved.createdAt,
        },
      },
    },
  )
  queueWebhookEvents(sessionId, 'task.reported')
  if (!saved.deliveredAt && !saved.droppedAt) {
    await taskReports().updateOne({ _id: id }, { $unset: { deliveryError: '' } })
    try {
      await enqueueTaskReport(id)
    } catch (error) {
      await taskReports().updateOne(
        { _id: id },
        {
          $set: {
            deliveryError:
              'Report delivery could not be queued. Retry the same report id and payload.',
          },
        },
      )
      throw error
    }
    await taskReports().updateOne({ _id: id }, { $set: { enqueuedAt: new Date() } })
  }

  return {
    report_id: report.reportId,
    status: report.status,
    delivery: taskReportDelivery((await taskReports().findOne({ _id: id })) ?? saved),
  }
}

/** The outbox repairs a crash between recording a report and adding its queue job. */
export async function recoverTaskReports() {
  const pending = await taskReports()
    .find({
      deliveredAt: { $exists: false },
      droppedAt: { $exists: false },
      enqueuedAt: { $exists: false },
    })
    .sort({ createdAt: 1 })
    .limit(100)
    .toArray()

  for (const report of pending) {
    await enqueueTaskReport(report._id)
    await taskReports().updateOne({ _id: report._id }, { $set: { enqueuedAt: new Date() } })
  }
}
