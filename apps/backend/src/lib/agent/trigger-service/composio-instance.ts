import { randomBytes } from 'node:crypto'

import { deleteComposioTrigger } from '@/lib/composio-triggers'
import { logError, logEvent } from '@/lib/observability'
import { getRedis, redisEnabled } from '@/lib/redis'

import { agentTriggers } from '../trigger-db'

import type { ComposioTriggerBinding } from '../trigger-db'
import type { ObjectId } from 'mongodb'

// Composio upserts by event, account and config, so Triggers with the same three
// share one instance. Whether an instance is still needed is decided by the rows
// that hold it. Starting one and writing the row that holds it, and checking the
// holders and deleting it, are each done under one lock per instance, so a
// release can never delete an instance that a create or resume is about to store.

const LOCK_TTL_MS = 30_000
const LOCK_WAIT_MS = 15_000
const LOCK_POLL_MS = 100
// Deletes the key only while it still holds this holder's token: a body that outlived the TTL
// must not free a lock another replica has taken since.
const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0"

const local = new Map<string, Promise<void>>()

/** Which instance a binding has: the same three Composio upserts by. */
function instanceKey(
  binding: Pick<ComposioTriggerBinding, 'event' | 'connectedAccountId' | 'config'>,
) {
  const config = Object.entries(binding.config).sort(([a], [b]) => a.localeCompare(b))

  return `composio:instance:${binding.connectedAccountId}:${binding.event}:${JSON.stringify(config)}`
}

/** The token the shared lock was taken with, or null when going ahead without it. */
async function acquireShared(key: string): Promise<string | null> {
  if (!redisEnabled()) return null
  const token = randomBytes(12).toString('hex')
  const deadline = Date.now() + LOCK_WAIT_MS

  for (;;) {
    try {
      if ((await getRedis().set(key, token, 'PX', LOCK_TTL_MS, 'NX')) === 'OK') return token
    } catch (error) {
      logError('agent.trigger.composio_lock_failed', error, {})

      return null
    }
    if (Date.now() >= deadline) {
      // A holder that died frees the key when it expires; going ahead is no worse than before.
      logEvent('warn', 'agent.trigger.composio_lock_timeout', {})

      return null
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS))
  }
}

/**
 * Runs `body` holding the binding's instance lock: in this process always, and
 * across replicas through Redis when it is configured. Not reentrant.
 */
export async function withComposioInstanceLock<T>(
  binding: Pick<ComposioTriggerBinding, 'event' | 'connectedAccountId' | 'config'>,
  body: () => Promise<T>,
): Promise<T> {
  const key = instanceKey(binding)
  const before = local.get(key) ?? Promise.resolve()
  let done!: () => void
  const mine = new Promise<void>((resolve) => {
    done = resolve
  })
  const tail = before.then(() => mine)

  local.set(key, tail)
  await before
  const shared = await acquireShared(key)

  try {
    return await body()
  } finally {
    if (shared)
      await getRedis()
        .eval(RELEASE_SCRIPT, 1, key, shared)
        .catch(() => undefined)
    done()
    if (local.get(key) === tail) local.delete(key)
  }
}

/**
 * Deletes the binding's instance when no enabled Trigger other than `exceptTriggerId` holds
 * it. Call it holding the lock. A paused Trigger does not hold one: it drops events at the
 * endpoint anyway, and turning it back on starts the instance again.
 */
export async function releaseComposioInstanceLocked(
  binding: ComposioTriggerBinding | undefined,
  exceptTriggerId?: ObjectId,
): Promise<void> {
  const triggerInstanceId = binding?.triggerInstanceId

  if (!triggerInstanceId) return
  try {
    const holder = await agentTriggers().findOne(
      {
        'composio.triggerInstanceId': triggerInstanceId,
        enabled: true,
        ...(exceptTriggerId ? { _id: { $ne: exceptTriggerId } } : {}),
      },
      { projection: { _id: 1 } },
    )

    if (!holder) await deleteComposioTrigger(triggerInstanceId)
  } catch (error) {
    // Best effort: an instance left running only sends events the endpoint drops.
    logError('agent.trigger.composio_release_failed', error, {
      trigger_instance_id: triggerInstanceId,
    })
  }
}

/** `releaseComposioInstanceLocked` under the binding's lock. */
export async function releaseComposioInstance(
  binding: ComposioTriggerBinding | undefined,
  exceptTriggerId?: ObjectId,
): Promise<void> {
  if (!binding?.triggerInstanceId) return
  await withComposioInstanceLock(binding, () =>
    releaseComposioInstanceLocked(binding, exceptTriggerId),
  )
}
