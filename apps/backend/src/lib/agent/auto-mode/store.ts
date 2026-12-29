// Full Access, per conversation: when the switch is on, the runtime's permission
// requests are allowed without asking (see openab-permission-bridge). A Task
// under a Bot has no switch of its own and runs in the mode of its topmost
// parent, the conversation its credentials come from. The collection keeps its
// original name; it once also held per-command grants.
import { credentialSourceOf } from '@/lib/agent/db/credential-source'
import { db } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { PersonActor } from '@/lib/identity/principal'
import { logError } from '@/lib/observability'

import type { StartMode } from './start-mode'
import type { PrincipalKind } from '@/lib/identity/principal'
import type { Collection, ObjectId } from 'mongodb'

export async function setupAutoModeIndexes(): Promise<void> {
  try {
    await authorizations().createIndex(
      { conversationId: 1, userId: 1 },
      { unique: true, background: true },
    )
    // The switch lives as long as its conversation. A TTL on updatedAt used to
    // delete it a week after it was set, however active the conversation was.
    try {
      await authorizations().dropIndex('updatedAt_1')
    } catch (err) {
      if ((err as { codeName?: string }).codeName !== 'IndexNotFound') throw err
    }
  } catch (err) {
    logError('agent.auto_mode.indexes_create_failed', err)
  }
}

type AutoModeAuthorizationsDoc = {
  _id?: ObjectId
  conversationId: string
  userId: string
  bypass?: boolean
  /** What set it last; absent on older rows and on defaults. */
  via?: PrincipalKind
  createdAt: Date
  updatedAt: Date
}

const AUTHORIZATIONS_COLLECTION = 'auto_mode_authorizations'
const authorizations = (): Collection<AutoModeAuthorizationsDoc> =>
  db().collection<AutoModeAuthorizationsDoc>(AUTHORIZATIONS_COLLECTION)

/** The conversation whose switch `conversationId` runs under: itself unless it is a Task under a Bot. */
export async function modeSource(conversationId: string): Promise<string> {
  return (await credentialSourceOf(conversationId))?.sessionId ?? conversationId
}

/**
 * First-turn preference: never overwrites an explicit toggle or a retry's state.
 * Returns whether it starts in Full Access.
 */
export async function startMode(
  conversationId: string,
  userId: string,
  start: StartMode,
): Promise<boolean> {
  const chosen = typeof start === 'object' && 'chosenBy' in start
  const person = chosen ? PersonActor.read(start.chosenBy) : undefined

  if (person && person.userId !== userId)
    throw new Error('A person chooses the mode of their own conversation only')
  const bypass = chosen
    ? true
    : typeof start === 'object'
      ? await getSessionBypass(start.sameAs, userId)
      : start === 'source-default'

  if ((await modeSource(conversationId)) !== conversationId) return bypass
  const now = new Date()

  await authorizations().updateOne(
    { conversationId, userId },
    {
      $setOnInsert: {
        conversationId,
        userId,
        createdAt: now,
        updatedAt: now,
        bypass,
        ...(person ? { via: person.via } : {}),
      },
    },
    { upsert: true },
  )

  return bypass
}

/**
 * The switch, set by a person and saved as theirs. The owner's covers every turn of the
 * conversation and anyone else's only their own (see `turnFullAccess`), so the two are
 * passed apart and never swapped. Returns whether it was the owner's.
 */
export async function setFullAccess(
  conversation: { sessionId: string; ownerUserId: string },
  person: PersonActor,
  enabled: boolean,
): Promise<boolean> {
  const { userId, via } = PersonActor.read(person)

  await saveBypass(conversation.sessionId, userId, enabled, via)

  return userId === conversation.ownerUserId
}

/** The switch of a thread, set by the conversation that made it: never more than it has itself. */
export async function setThreadFullAccess(
  threadId: string,
  from: { sessionId: string; userId: string },
  enabled: boolean,
): Promise<void> {
  if (enabled && !(await getSessionBypass(from.sessionId, from.userId)))
    throw new Error('Only a conversation in Full Access can give a thread Full Access.')
  await saveBypass(threadId, from.userId, enabled, 'conversation')
}

async function saveBypass(
  conversationId: string,
  userId: string,
  enabled: boolean,
  via: PrincipalKind,
): Promise<void> {
  if ((await modeSource(conversationId)) !== conversationId) {
    throw new AppError(
      409,
      'mode_follows_bot',
      "A Task under a Bot runs in its Bot's permission mode. Change the mode on the Bot.",
    )
  }
  const now = new Date()

  await authorizations().updateOne(
    { conversationId, userId },
    {
      $setOnInsert: { conversationId, userId, createdAt: now },
      $set: { bypass: enabled, via, updatedAt: now },
    },
    { upsert: true },
  )
}

export async function getSessionBypass(conversationId: string, userId: string): Promise<boolean> {
  const doc = await authorizations().findOne(
    { conversationId: await modeSource(conversationId), userId },
    { projection: { bypass: 1 } },
  )

  return doc?.bypass === true
}

/**
 * Whether a turn runs in Full Access: the owner's switch, whoever sends it, or one the
 * sender turned on themselves. A default row has no `via`, so it counts for the owner only.
 */
export async function turnFullAccess(
  conversationId: string,
  ownerUserId: string,
  senderUserId: string,
): Promise<boolean> {
  const doc = await authorizations().findOne(
    {
      conversationId: await modeSource(conversationId),
      bypass: true,
      $or: [{ userId: ownerUserId }, { userId: senderUserId, via: { $exists: true } }],
    },
    { projection: { _id: 1 } },
  )

  return doc !== null
}

/** Drops the switch of a conversation that is being removed. */
export async function forgetMode(conversationId: string, userId: string): Promise<void> {
  await authorizations().deleteOne({ conversationId, userId })
}
