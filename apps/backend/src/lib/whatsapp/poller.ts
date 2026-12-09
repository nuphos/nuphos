import { randomUUID } from 'node:crypto'

import { sealers } from '@/lib/byos/secrets'
import { logError, logEvent } from '@/lib/observability'

import { createWhatsAppClient, WhatsAppError } from './api'
import { whatsappAgents } from './store'
import { handleWhatsAppMessage } from './turn'

import type { WhatsAppClient, WhatsAppText } from './api'
import type { WhatsAppAgent } from './store'

const LEASE_MS = 60_000
const SCAN_MS = 10_000
const BACKOFF_MS = { conflict: 30_000, rate_limited: 60_000, unavailable: 5_000 } as const

/**
 * Polls until `signal` aborts, handing each message to `onMessage` in order and
 * the offset after it to `saveOffset`. Returns 'invalid_token' once WhatsApp
 * says the key is revoked; every other failure waits and polls again.
 */
export async function pollLoop(args: {
  client: Pick<WhatsAppClient, 'poll'>
  offset?: string
  signal: AbortSignal
  onMessage: (message: WhatsAppText) => Promise<void>
  saveOffset: (offset: string) => Promise<void>
  sleep?: (ms: number) => Promise<void>
}): Promise<'stopped' | 'invalid_token'> {
  const { client, signal } = args
  const sleep = args.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let offset = args.offset
  // A turn can run for minutes; polling carries on while messages wait in line.
  let queue: Promise<void> = Promise.resolve()

  while (!signal.aborted) {
    try {
      const updates = await client.poll({ offset, signal })

      for (const message of updates.messages) {
        queue = queue.then(() => args.onMessage(message))
      }
      if (updates.nextOffset && updates.nextOffset !== offset) {
        offset = updates.nextOffset
        await args.saveOffset(offset)
      }
    } catch (err) {
      if (signal.aborted) break
      const failure = err instanceof WhatsAppError ? err.failure : 'unavailable'

      if (failure === 'invalid_token') return 'invalid_token'
      logEvent('warn', 'whatsapp.poll.failed', { failure })
      await sleep(BACKOFF_MS[failure])
    }
  }

  return 'stopped'
}

const instanceId = randomUUID()
const loops = new Map<string, AbortController>() // Agent id → its poll loop.
let scanTimer: ReturnType<typeof setInterval> | null = null

async function run(agent: WhatsAppAgent): Promise<void> {
  const key = agent._id.toString()
  const abort = new AbortController()
  const owned = { _id: agent._id, leaseOwner: instanceId }
  const renew = setInterval(
    () =>
      void whatsappAgents()
        .updateOne(
          { ...owned, invalid: { $exists: false } },
          { $set: { leaseUntil: new Date(Date.now() + LEASE_MS) } },
        )
        // Disconnected or revoked meanwhile: stop polling.
        .then((result) => result.matchedCount === 0 && abort.abort())
        .catch((err) => logError('whatsapp.lease.error', err)),
    LEASE_MS / 3,
  )

  loops.set(key, abort)
  try {
    const client = createWhatsAppClient({ token: sealers.whatsapp.open(agent.token) })
    const outcome = await pollLoop({
      client,
      offset: agent.offset,
      signal: abort.signal,
      onMessage: (message) => handleWhatsAppMessage({ agent, client, message }),
      saveOffset: async (offset) => {
        await whatsappAgents().updateOne(owned, { $set: { offset } })
      },
    })

    if (outcome === 'invalid_token') {
      logEvent('warn', 'whatsapp.agent.invalid_token', { team_id: agent.teamId })
      await whatsappAgents().updateOne(owned, { $set: { invalid: true } })
    }
  } catch (err) {
    logError('whatsapp.poller.error', err, { team_id: agent.teamId })
  } finally {
    clearInterval(renew)
    loops.delete(key)
    await whatsappAgents()
      .updateOne(owned, { $unset: { leaseOwner: '', leaseUntil: '' } })
      .catch(() => {})
  }
}

// Our own agents hold a live lease (renewed above), so only agents nobody polls
// are up for the taking.
async function scan(): Promise<void> {
  for (;;) {
    const now = new Date()
    const agent = await whatsappAgents().findOneAndUpdate(
      {
        invalid: { $exists: false },
        $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
      },
      { $set: { leaseOwner: instanceId, leaseUntil: new Date(now.getTime() + LEASE_MS) } },
      { returnDocument: 'after' },
    )

    if (!agent) return
    void run(agent)
  }
}

export async function initWhatsAppPoller(): Promise<void> {
  const tick = () => void scan().catch((err) => logError('whatsapp.scan.error', err))

  tick()
  scanTimer = setInterval(tick, SCAN_MS)
}

export function shutdownWhatsAppPoller(): void {
  if (scanTimer) clearInterval(scanTimer)
  for (const abort of loops.values()) abort.abort()
}
