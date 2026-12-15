import { countUnreadConversations, getConversationBySessionId } from '@/lib/agent/db'
import { findProposedPlanNumberForConversation } from '@/lib/agent/plans'
import { logError } from '@/lib/observability'

import { createPushAdmitter } from './admit'
import { apnsCredentials, sendApns } from './apns'
import { sendAndroidAlert, sendAndroidBadge } from './badge'
import { botDestination } from './bot-destination'
import { pushDeviceStore } from './devices'
import { fcmProjectId, sendFcm, sendFcmBadge } from './fcm'
import { sendIos } from './ios'
import { apsSound, showingOnCard, splitByCard } from './live-activity-quiet'
import { quietTriggerEnd } from './notifiable-run'
import { notificationIdentity } from './notification-identity'
import { HIDDEN_ALERT, hidesPreviews, pushPreviews } from './previews'
import { approvalToolName, classifyTurn, conversationTitle, outcomeBody } from './turn-outcome'
import { watcherCanRead } from './watchers'

import type { ApnsCredentials, ApnsRequest, ApnsResponse } from './apns'
import type { PushDevice, PushDeviceStore } from './devices'
import type { FcmRequest, FcmResponse } from './fcm'
import type { SessionAps } from './live-activity-quiet'
import type { NotifiableRun } from './notifiable-run'
import type { PushConversation } from './notification-identity'
import type { TurnOutcome } from './turn-outcome'

export type { NotifiableRun } from './notifiable-run'

export type TurnNotifierDeps = {
  fcmProject?: () => string | null
  sendFcm?: (projectId: string, request: FcmRequest) => Promise<FcmResponse>
  sendFcmBadge?: typeof sendFcmBadge
  credentials: () => ApnsCredentials | null
  devices: PushDeviceStore
  send: (credentials: ApnsCredentials, request: ApnsRequest) => Promise<ApnsResponse>
  conversation: (sessionId: string) => Promise<PushConversation | null>
  proposedPlanNumber: (
    sessionId: string,
    scope: { teamId?: string; userId: string },
    since: Date,
  ) => Promise<number | null>
  unreadCount: (userId: string) => Promise<number>
  canRead: (conversation: PushConversation, userId: string) => Promise<boolean>
  schedule: (work: () => void, delayMs: number) => void
  now: () => number
  onCard?: (userId: string, sessionId: string) => Promise<ReadonlySet<string>>
  previews?: (teamId: string) => Promise<boolean>
}

export const BADGE_DEBOUNCE_MS = 5_000

type Alert = {
  title: string
  body: string
  subtitle?: string
  sessionId?: string
  teamId?: string
  aps?: SessionAps
  speaker?: ReturnType<typeof notificationIdentity> // Not the conversation it opens: a Bot in a channel.
}

type Content = { text: string; quiet?: boolean } | null // quiet: see splitByCard
type Delivery = {
  run: NotifiableRun
  body: (conversation: PushConversation | null) => Promise<Content> | Content
}

export function createTurnNotifier(deps: TurnNotifierDeps) {
  const { admit, trackedKeys } = createPushAdmitter(deps.now)
  const badgePending = new Set<string>()

  const send = (devices: PushDevice[], payload: Record<string, unknown>, collapseId: string) =>
    sendIos(deps, devices, payload, collapseId)

  /** This user's devices that what is configured can reach. */
  async function reachable(userId: string): Promise<PushDevice[]> {
    const projectId = deps.fcmProject?.()

    return (await deps.devices.listForUser(userId)).filter((device) =>
      device.platform === 'ios'
        ? Boolean(deps.credentials())
        : Boolean(deps.sendFcm) && Boolean(projectId) && device.projectId === projectId,
    )
  }

  /** One alert; without a conversation it opens the app, and Android, which needs one, is skipped. */
  async function alertUser(
    userId: string,
    devices: PushDevice[],
    push: Alert,
    conversation?: PushConversation | null,
  ): Promise<void> {
    const { sessionId, teamId, aps, speaker, ...shown } = push
    const alert = (await hidesPreviews(deps, teamId)) ? HIDDEN_ALERT : shown
    const projectId = deps.fcmProject?.()
    const badge = await deps.unreadCount(userId)
    const botId =
      sessionId && conversation
        ? await botDestination(sessionId, conversation, deps.conversation)
        : null
    const agentIdentity = conversation ? (speaker ?? notificationIdentity(conversation)) : undefined

    if (sessionId && teamId && deps.sendFcm && projectId)
      await sendAndroidAlert(
        devices,
        projectId,
        { userId, teamId, sessionId, ...alert, badge, ...(agentIdentity ? { agentIdentity } : {}) },
        deps.sendFcm,
        (token) => deps.devices.removeToken(token),
      )
    await send(
      devices,
      {
        aps: {
          alert,
          badge,
          ...apsSound(aps),
          ...(sessionId ? { 'thread-id': sessionId } : {}),
          ...aps,
        },
        accountId: userId,
        ...(agentIdentity ? { agentIdentity } : {}),
        ...(sessionId ? { sessionId } : {}),
        // A Bot's notification opens the Bot's chat, not the Task it started.
        ...(botId ? { botId } : {}),
        ...(teamId ? { teamId } : {}),
      },
      sessionId ?? `nudge:${userId}`,
    )
  }

  async function deliver({ run, run: { sessionId }, body }: Delivery): Promise<void> {
    if (!deps.credentials() && !deps.fcmProject?.()) return
    const conversation = await deps.conversation(run.sessionId)
    const teamId = run.trace?.teamId ?? conversation?.teamId
    let text: Promise<Content> | undefined

    await Promise.all(
      (conversation?.watcherIds ?? []).map(async (userId) => {
        if (!(await deps.canRead(conversation!, userId))) return
        const devices = await reachable(userId)

        if (devices.length === 0) return
        text ??= Promise.resolve(body(conversation))
        const content = await text

        if (content === null || !admit(userId, run.sessionId)) return
        await run.activityRecorded
        const push = { title: conversationTitle(conversation), body: content.text, teamId }
        const showing = content.quiet ? deps.onCard : undefined

        for (const [targets, aps] of await splitByCard(showing, userId, sessionId, devices))
          await alertUser(userId, targets, { ...push, sessionId, aps }, conversation)
      }),
    )
  }

  async function refreshBadge(userId: string): Promise<void> {
    badgePending.delete(userId)
    const devices = await deps.devices.listForUser(userId)

    if (devices.length === 0) return
    const badge = await deps.unreadCount(userId)
    const project = deps.fcmProject?.()

    if (project && deps.sendFcmBadge)
      await sendAndroidBadge(devices, project, userId, badge, deps.sendFcmBadge, (token) =>
        deps.devices.removeToken(token),
      )
    await send(devices, { accountId: userId, aps: { badge } }, 'badge')
  }

  async function planNumber(run: NotifiableRun, conversation: PushConversation | null) {
    return deps.proposedPlanNumber(
      run.sessionId,
      {
        teamId: run.trace?.teamId ?? conversation?.teamId,
        userId: run.trace?.userId ?? run.userId,
      },
      new Date(run.createdAt),
    )
  }

  return {
    trackedKeys,
    async runEnded(run: NotifiableRun): Promise<void> {
      const outcome: TurnOutcome | null = classifyTurn({
        frames: run.frames,
        aborted: run.abortController.signal.aborted,
        awaitingAuthorization: run.awaitingAuthorization,
        awaitingDecision: run.awaitingDecision,
      })

      if (!outcome || (outcome.kind === 'approval' && run.approvalPushed)) return
      // Woken by a channel, it speaks there (channel_post); its last words are its own note.
      if (run.channelWoken && outcome.kind === 'finished') return
      await deliver({
        run,
        body: async (conversation) => {
          const plan = outcome.kind === 'failed' ? null : await planNumber(run, conversation)

          // Silence never hides approvals, errors, or plans discovered outside MCP.
          const quiet = quietTriggerEnd(run, conversation)
          const silent = outcome.kind === 'finished' && (quiet || !outcome.text.trim())

          if (silent && plan === null) return null

          return { text: outcomeBody(outcome, plan), quiet: outcome.kind === 'finished' && !plan }
        },
      })
    },
    async approvalRequested(run: NotifiableRun): Promise<void> {
      if (run.approvalPushed) return
      run.approvalPushed = true
      const toolName = approvalToolName(run.frames)

      await deliver({
        run,
        body: () => ({
          text: outcomeBody({ kind: 'approval', ...(toolName ? { toolName } : {}) }, null),
        }),
      })
    },
    /** Asks someone to act on a conversation; it opens there only for someone who can read it. */
    async nudge(userId: string, push: Alert & { sessionId: string }): Promise<void> {
      if (!deps.credentials() && !deps.fcmProject?.()) return
      const devices = await reachable(userId)

      if (devices.length === 0 || !admit(userId, `nudge:${push.sessionId}`)) return
      const conversation = await deps.conversation(push.sessionId)
      const readable = conversation !== null && (await deps.canRead(conversation, userId))

      await alertUser(
        userId,
        devices,
        readable ? push : { ...push, sessionId: undefined },
        readable ? conversation : null,
      )
    },
    /** Reading on one device clears the badge on the others. Debounced per user. */
    badgeChanged(userId: string): void {
      if ((!deps.credentials() && !deps.fcmProject?.()) || badgePending.has(userId)) return
      badgePending.add(userId)
      deps.schedule(() => {
        void refreshBadge(userId).catch((error: unknown) => {
          logError('push.badge_failed', error)
        })
      }, BADGE_DEBOUNCE_MS)
    },
  }
}

let notifier: ReturnType<typeof createTurnNotifier> | null = null

function defaultNotifier() {
  notifier ??= createTurnNotifier({
    credentials: apnsCredentials,
    fcmProject: fcmProjectId,
    sendFcm,
    sendFcmBadge,
    devices: pushDeviceStore,
    send: sendApns,
    conversation: getConversationBySessionId,
    proposedPlanNumber: findProposedPlanNumberForConversation,
    unreadCount: (userId) => countUnreadConversations(userId),
    canRead: (conversation, userId) => watcherCanRead(conversation, userId),
    schedule: (work, delayMs) => {
      setTimeout(work, delayMs).unref()
    },
    now: Date.now,
    onCard: showingOnCard,
    previews: pushPreviews,
  })

  return notifier
}

function background(event: string, work: () => Promise<void>): void {
  if (!apnsCredentials() && !fcmProjectId()) return
  void work().catch((error: unknown) => {
    logError(event, error)
  })
}

export function notifyAgentRunEnded(run: NotifiableRun): void {
  background('push.run_ended_failed', () => defaultNotifier().runEnded(run))
}

export function notifyApprovalRequested(run: NotifiableRun): void {
  background('push.approval_failed', () => defaultNotifier().approvalRequested(run))
}

/** Each user's devices, rate limited like any push; see sign-in-request.ts. */
export function notifyNudge(
  userIds: string[],
  push: Alert & { sessionId: string; teamId: string },
): void {
  for (const userId of userIds)
    background('push.nudge_failed', () => defaultNotifier().nudge(userId, push))
}

export function notifyBadgeChanged(userId: string): void {
  if (apnsCredentials() || fcmProjectId()) defaultNotifier().badgeChanged(userId)
}
