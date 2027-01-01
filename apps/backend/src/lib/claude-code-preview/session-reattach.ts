import { config } from '@/config'
import { getConversationPreviewAttachment, isConversationArchived } from '@/lib/agent/db'
import { sameRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { parseLocalRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { holderChannel, parseJson } from '@/lib/agent/devices/local-runtime/protocol'
import { trackAgentProducer } from '@/lib/agent/producer-drain'
import { isShuttingDown } from '@/lib/lifecycle'
import { errorTelemetryProperties, logError, logEvent } from '@/lib/observability'
import { notifyLiveActivities } from '@/lib/push/live-activities'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { invokeUpdateHandler, observeAutonomousUpdates } from './autonomous-session-observer'
import { markBackgroundWorkLost, noteLostInnerSession } from './background-work'
import { publishLostSessionHandoff } from './runtime-handoff-store'
import { forgetRuntimeState, holdRuntimeState } from './runtime-state-store'
import { storedRuntime } from './session-context'
import { claimSession, holdSession } from './session-holder'
import { releaseSession } from './session-release'
import { closeAutonomousTranscript, RUNTIME_CWD, sessionWorking } from './team-openab-runtime'

import type { TeamPreviewClient, TeamSession } from './team-openab-runtime'

export const REATTACH_DELAYS_MS = config.agent.sessionReattachDelaysMs

type Sleep = (ms: number) => Promise<void>
const sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Whether the computer holding a local runtime is online now; a cloud runtime always is. */
export async function isOnline(url: string): Promise<boolean> {
  const computer = parseLocalRuntimeUrl(url)

  return !computer || Boolean(await runtimePresenceStore().get(computer.userId, computer.deviceId))
}

/**
 * Resolves once the computer holding a local runtime is online: at once while
 * its tunnel is open, else at that tunnel's next heartbeat. A cloud runtime has
 * no such signal and resolves at once.
 */
export async function untilOnline(url: string): Promise<void> {
  const computer = parseLocalRuntimeUrl(url)

  if (!computer) return
  let online = () => {}
  const back = new Promise<void>((resolve) => {
    online = resolve
  })
  const stop = await tunnelBus().subscribe(
    holderChannel(computer.userId, computer.deviceId),
    (raw) => {
      if (parseJson<{ t?: string }>(raw)?.t === 'ping') online()
    },
  )

  try {
    if (await isOnline(url)) return
    await back
  } finally {
    stop()
  }
}

/**
 * Ends a transcript a lost transport left open, once the session could not get
 * back on. A drop the session recovers from never ends it: the same native turn
 * carries on over the reattached transport (#704).
 */
export async function endAutonomousTranscriptAfterLoss(session: TeamSession): Promise<void> {
  const update = { kind: 'interrupted', reason: 'runtime_connection_lost' } as const

  if (!closeAutonomousTranscript(session, update)) return
  await invokeUpdateHandler(session, update).catch((error: unknown) => {
    logError('agent.chat.preview_autonomous_handler.error', error, {
      team_id: session.teamId,
      session_id: session.conversationId,
    })
  })
}

/**
 * The gateway routes a session's runtime-owned output (background-task
 * continuations, wakeups) to the last connection that resumed it. When that
 * shared transport goes away, nothing else resumes the session until the user
 * speaks, and the runtime parks the continuation as "output connection lost".
 */
export function observeSession(session: TeamSession): void {
  observeAutonomousUpdates(session)
  holdSession(session)
  const transport = session.client
  const release = holdRuntimeState(
    transport,
    session.teamId,
    session.openabSessionId,
    session.conversationId,
  )
  const onLost = () => {
    // The list falls back to dormant until the reattached transport reports.
    forgetRuntimeState(session.teamId, session.openabSessionId)
    // The card says the runtime cannot be reached; its next report moves it on.
    notifyLiveActivities(session.conversationId, { state: 'disconnected' })
    // A close after a retire finds the first attempt running; keep its outcome.
    if (session.reattaching) return
    session.reattached = reattachAfterTransportLoss(session, transport)
    // A turn in flight continues once the session is back. Giving up ends it,
    // and so does a reattach that found the agent gone: no frame will come.
    const ended = session.reattached.then(
      async (back) => {
        if (!back || session.innerSessionLost) await endAutonomousTranscriptAfterLoss(session)
      },
      () => endAutonomousTranscriptAfterLoss(session),
    )

    // A draining replica gives up at once; shutdown waits until the ended turn is saved.
    if (isShuttingDown()) void trackAgentProducer(() => ended)
  }
  const stopClosed = transport.onClosed(onLost)
  const stopRetired = transport.onRetired(onLost)
  const stopUpdates = session.stopObserving

  session.stopObserving = () => {
    stopClosed()
    stopRetired()
    release()
    stopUpdates?.()
  }
}

export async function resumeSessionOn(
  session: TeamSession,
  client: TeamPreviewClient,
): Promise<{ alive: boolean }> {
  const previous = session.client

  session.client = client
  observeSession(session)
  let result: { alive: boolean }

  try {
    const runtime = await storedRuntime(session)

    result = await client.loadSession(
      session.openabSessionId,
      RUNTIME_CWD,
      session.mcpServers,
      session.systemPrompt,
      runtime,
    )
  } catch (error) {
    if (session.client === client) {
      session.client = previous
      observeSession(session)
    }
    throw error
  }
  if (!result.alive) {
    session.innerSessionLost = true
    logEvent('warn', 'agent.openab_session.inner_session_lost', {
      team_id: session.teamId,
      session_id: session.conversationId,
      openab_session_id: session.openabSessionId,
    })
    await noteLostInnerSession(session)
  }

  return result
}

/**
 * `stillOwned`, separating "someone else owns this now" from "the bookkeeping
 * read failed". The first ends reattachment; the second is worth retrying and
 * says nothing about the agent process either way.
 */
async function owned(
  session: TeamSession,
  transport: TeamPreviewClient,
  attempt: number,
): Promise<'yes' | 'no' | 'unknown'> {
  try {
    return (await stillOwned(session, transport)) ? 'yes' : 'no'
  } catch (error) {
    logError('agent.openab_session.reattach_ownership_unknown', error, {
      team_id: session.teamId,
      session_id: session.conversationId,
      attempt: attempt + 1,
    })

    return 'unknown'
  }
}

async function stillOwned(session: TeamSession, transport: TeamPreviewClient): Promise<boolean> {
  const key = `${session.teamId}:${session.conversationId}`

  if (session.client !== transport) return false
  if (sessionsByConversation.get(key) !== session) return false
  // An idle archived conversation's session goes instead of coming back on each reconnect: its
  // next prompt after an unarchive opens one from the store. One still working comes back.
  if (
    !sessionWorking(session) &&
    (await isConversationArchived(session.conversationId, session.teamId))
  ) {
    // A turn that unarchived it may have taken the session over while this read ran.
    if (session.client === transport) releaseSession(session, 'archived')

    return false
  }
  const attachment = await getConversationPreviewAttachment(session.conversationId, session.teamId)

  if (
    !attachment ||
    !sameRuntimeUrl(attachment.runtimeUrl, session.endpoint.url) ||
    attachment.openabSessionId !== session.openabSessionId
  )
    return false

  return claimSession(session)
}

/** Retries wait for an offline computer, so an outage of any length spends
 *  no attempts and the session comes back when the computer does. False: someone
 *  else holds the session now. Rejects once every retry failed against the runtime. */
export async function reattachAfterTransportLoss(
  session: TeamSession,
  transport: TeamPreviewClient,
  delays: number[] = REATTACH_DELAYS_MS,
  wait: Sleep = (ms) => sleep(ms).then(() => untilOnline(session.endpoint.url)),
): Promise<boolean> {
  if (session.reattaching) return false
  session.reattaching = transport
  // Set only by a failure against the runtime itself, never by a bookkeeping
  // read that happened to throw: a Mongo hiccup is no evidence about the
  // agent process.
  let failure: { error: unknown; attempts: number } | undefined

  try {
    for (const [attempt, delay] of delays.entries()) {
      if (delay > 0) await wait(delay)
      const ownership = await owned(session, transport, attempt)

      if (ownership === 'unknown') continue
      // Superseded, perhaps long after a wait for the computer: whoever holds
      // the session now owns its story, so this attempt writes nothing.
      if (ownership === 'no') return false
      // A draining replica hands the session on, even in a loop that began before
      // the drain: winning it back would strand its output here when this one exits.
      if (isShuttingDown()) {
        await publishLostSessionHandoff(session).catch(async (error: unknown) => {
          logError('agent.runtime_handoff.publish_failed', error, {
            team_id: session.teamId,
            session_id: session.conversationId,
          })
          await markBackgroundWorkLost(session, 'unreachable')
        })

        return false
      }
      try {
        const client = await registry.acquire(session.teamId, session.endpoint)

        if (session.client !== transport) return false
        await resumeSessionOn(session, client)
        logEvent('info', 'agent.openab_session.reattached', {
          team_id: session.teamId,
          session_id: session.conversationId,
          attempt: attempt + 1,
        })

        return true
      } catch (error) {
        failure = { error, attempts: attempt + 1 }
      }
    }
    // Every retry is spent and the session is still off the air. Whether the
    // process that held it survived is unknown, so the conversation is told
    // that much and no more. Recorded here rather than on the first failure
    // so a blip the next attempt recovers from says nothing. A computer that
    // went offline is expected, so this is one warning, not an error per try.
    if (failure) {
      logEvent('warn', 'agent.openab_session.reattach_failed', {
        ...errorTelemetryProperties(failure.error),
        team_id: session.teamId,
        session_id: session.conversationId,
        runtime_id: session.endpoint.runtimeId,
        device_id: session.endpoint.local?.deviceId,
        attempts: failure.attempts,
      })
      await markBackgroundWorkLost(session, 'unreachable')
      // Unlike being superseded, giving up loses the turn: a lost-turn check says so.
      throw failure.error
    }

    return false
  } finally {
    if (session.reattaching === transport) session.reattaching = undefined
  }
}
