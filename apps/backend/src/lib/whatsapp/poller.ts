import { randomUUID } from 'node:crypto'

import { sealers } from '@/lib/byos/secrets'
import { getTeamMembership } from '@/lib/identity'
import { logError, logEvent } from '@/lib/observability'

import { createWhatsAppClient, WhatsAppError } from './api'
import { whatsappAgents } from './store'
import { handleWhatsAppMessage } from './turn'

import type { WhatsAppClient, WhatsAppText } from './api'
import type { WhatsAppAgent } from './store'
import type { ObjectId } from 'mongodb'

const LEASE_MS = 60_000
const SCAN_MS = 10_000
const MAX_UNAVAILABLE_MS = 60_000
const BACKOFF_MS = { conflict: 30_000, rate_limited: 60_000, unavailable: 5_000 } as const

type Progress = {
  offset?: string
  lastMessageId?: string
  peer?: string
  senderChanged?: boolean
}

/**
 * Polls until `signal` aborts. `onMessage` resolves once a message is admitted
 * (the turn itself carries on in the background), and `save` runs only after
 * that, so a restart re-reads at most what was not admitted yet. Messages from
 * anyone but the first sender are dropped. Returns 'invalid_token' once
 * WhatsApp says the key is revoked; every other failure waits and polls again.
 */
export async function pollLoop(args: {
  client: Pick<WhatsAppClient, 'poll'>
  progress: Progress
  signal: AbortSignal
  onMessage: (message: WhatsAppText) => Promise<void>
  save: (patch: Progress) => Promise<void>
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}): Promise<'stopped' | 'invalid_token'> {
  const { client, signal } = args
  const sleep = args.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const random = args.random ?? Math.random
  let { offset, lastMessageId, peer, senderChanged } = args.progress
  let unavailable = 0

  while (!signal.aborted) {
    try {
      const updates = await client.poll({ offset, signal })

      unavailable = 0
      // A replayed batch starts with messages that were admitted before the restart.
      const fresh = updates.messages.slice(
        updates.messages.findIndex((m) => m.id === lastMessageId) + 1,
      )

      for (const message of fresh) {
        if (signal.aborted) break
        if (!peer) {
          peer = message.from
          await args.save({ peer })
        }
        if (message.from === peer) await args.onMessage(message)
        else logEvent('warn', 'whatsapp.sender.dropped')

        // Another identifier marks the connection. Only a reconnect by the member
        // rebinds it, never a message.
        const changed = message.from !== peer

        lastMessageId = message.id
        await args.save({
          lastMessageId,
          ...(changed !== Boolean(senderChanged) && { senderChanged: changed }),
        })
        senderChanged = changed
      }
      if (!signal.aborted && updates.nextOffset && updates.nextOffset !== offset) {
        offset = updates.nextOffset
        await args.save({ offset })
      }
    } catch (err) {
      if (signal.aborted) break
      const failure = err instanceof WhatsAppError ? err.failure : 'unavailable'

      if (failure === 'invalid_token') return 'invalid_token'
      // Our own storage failing is logged as such, then waited out like an outage.
      logEvent('warn', 'whatsapp.poll.failed', {
        failure: err instanceof WhatsAppError ? failure : 'internal',
      })
      const base =
        failure === 'unavailable'
          ? Math.min(BACKOFF_MS.unavailable * 2 ** unavailable++, MAX_UNAVAILABLE_MS)
          : BACKOFF_MS[failure]

      await sleep(base * (0.5 + random() / 2))
    }
  }

  return 'stopped'
}

const loops = new Map<string, AbortController>() // Agent id → its poll loop.
// Lease times come from the database clock, so instances with skewed clocks agree.
const leaseUntil = { $add: ['$$NOW', LEASE_MS] }

/**
 * Extends this claim's lease. False means stop polling: the agent was
 * disconnected, reconnected, revoked or taken by another instance, or its
 * member left the team (which also drops the sealed key).
 */
export async function renewLease(agent: WhatsAppAgent): Promise<boolean> {
  if (!(await getTeamMembership(agent.userId, agent.teamId))) {
    await whatsappAgents().deleteOne({ _id: agent._id })

    return false
  }
  const result = await whatsappAgents().updateOne(
    { _id: agent._id, leaseOwner: agent.leaseOwner, invalid: { $exists: false } },
    [{ $set: { leaseUntil } }],
  )

  return result.matchedCount > 0
}

/**
 * Writes progress only while this instance holds the lease. A write that
 * matches nothing means another instance took over and will redo from the last
 * saved progress, so this loop stops admitting at once.
 */
export async function saveProgress(
  owned: { _id: ObjectId; leaseOwner: string },
  abort: AbortController,
  patch: Progress,
): Promise<void> {
  const { matchedCount } = await whatsappAgents().updateOne(owned, { $set: patch })

  if (matchedCount === 0) abort.abort()
}

async function run(agent: WhatsAppAgent): Promise<void> {
  const key = agent._id.toString()
  const abort = new AbortController()
  const owned = { _id: agent._id, leaseOwner: agent.leaseOwner! }
  const renew = setInterval(
    () =>
      void renewLease(agent)
        .then((held) => held || abort.abort())
        .catch((err) => logError('whatsapp.lease.error', err)),
    LEASE_MS / 3,
  )

  // A new claim means the old one is gone. Stopping its loop now frees the feed,
  // which only one poll at a time may read.
  loops.get(key)?.abort()
  loops.set(key, abort)
  try {
    const client = createWhatsAppClient({ token: sealers.whatsapp.open(agent.token) })
    const outcome = await pollLoop({
      client,
      progress: agent,
      signal: abort.signal,
      onMessage: (message) =>
        handleWhatsAppMessage({ agent, client, message, signal: abort.signal }),
      save: (patch) => saveProgress(owned, abort, patch),
    })

    if (outcome === 'invalid_token') {
      logEvent('warn', 'whatsapp.agent.invalid_token', { team_id: agent.teamId })
      await whatsappAgents().updateOne(owned, { $set: { invalid: true } })
    }
  } catch (err) {
    logError('whatsapp.poller.error', err, { team_id: agent.teamId })
  } finally {
    clearInterval(renew)
    if (loops.get(key) === abort) loops.delete(key)
    await whatsappAgents()
      .updateOne(owned, { $unset: { leaseOwner: '', leaseUntil: '' } })
      .catch(() => {})
  }
}

// Polled agents hold a live lease (renewed above), so only agents nobody polls
// are up for the taking. Each claim gets its own id: a reconnect takes the lease
// away, and the loop it replaced must not match the next claim.
export async function scan(): Promise<void> {
  for (;;) {
    const agent = await whatsappAgents().findOneAndUpdate(
      {
        invalid: { $exists: false },
        $or: [{ leaseUntil: { $exists: false } }, { $expr: { $lte: ['$leaseUntil', '$$NOW'] } }],
      },
      [{ $set: { leaseOwner: randomUUID(), leaseUntil } }],
      { returnDocument: 'after' },
    )

    if (!agent) return
    void run(agent)
  }
}

/** Starts claiming and polling agents; returns the function that stops them. */
export function startWhatsAppPoller(): () => void {
  const tick = () => void scan().catch((err) => logError('whatsapp.scan.error', err))

  tick()
  const timer = setInterval(tick, SCAN_MS)

  return () => {
    clearInterval(timer)
    for (const abort of loops.values()) abort.abort()
  }
}
