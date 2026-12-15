import { db, withTransaction } from '@/lib/db'
import { AppError } from '@/lib/errors'

import { agentConversations, escapeRegExp } from './shared'

import type { AgentConversation } from './shared'
import type { ResourceActor, SessionResource } from '../session-resources'
import type { ClientSession, Filter, ObjectId } from 'mongodb'

type Link = {
  conversationId: ObjectId
  sessionId: string
  teamId: string
  resource: SessionResource
}
export const resourceLinks = () => db().collection<Link>('agent_resource_links')

export async function setupLinkIndexes() {
  await resourceLinks().createIndex({ conversationId: 1, 'resource.key': 1 }, { unique: true })
  await resourceLinks().createIndex({ 'resource.key': 1 })
  await resourceLinks().createIndex({ teamId: 1, 'resource.number': 1 })
  await resourceLinks().createIndex({ sessionId: 1, 'resource.id': 1 })
}

// Releases before #7217 could keep a conversation's links in its own
// `linkedResources` array. Moving them and bumping the revision happen in one
// transaction, so an older replica that reads both shapes sees each link once.
async function moveLegacyLinks(filter: Filter<AgentConversation>, session: ClientSession) {
  const parent = await agentConversations().findOneAndUpdate(
    filter,
    { $inc: { resourceLinkRevision: 1 }, $unset: { linkedResources: '' } },
    {
      session,
      returnDocument: 'before',
      projection: { sessionId: 1, teamId: 1, linkedResources: 1 },
    },
  )

  if (parent?.linkedResources?.length) {
    const identity = {
      conversationId: parent._id,
      sessionId: parent.sessionId,
      teamId: parent.teamId!,
    }

    await resourceLinks().bulkWrite(
      parent.linkedResources.map((old) => ({
        updateOne: {
          filter: { ...identity, 'resource.key': old.key },
          update: { $setOnInsert: { ...identity, resource: old } },
          upsert: true,
        },
      })),
      { session },
    )
  }

  return parent
}

/** Moves every array an older release left behind; a no-op once none remain. */
export async function backfillResourceLinks() {
  // Matching a string key stays on the `linkedResources.key` index; an empty array has nothing to move.
  const legacy = { 'linkedResources.key': { $type: 'string' } } as const
  let moved = 0

  for (;;) {
    const batch = await agentConversations()
      .find(legacy, { projection: { _id: 1 } })
      .limit(100)
      .toArray()

    if (!batch.length) return moved
    for (const { _id } of batch) {
      // Counted after commit, since the driver may retry the body.
      let found = false as boolean

      await withTransaction(async (session) => {
        found = Boolean(await moveLegacyLinks({ _id, ...legacy }, session))
      })
      if (found) moved += 1
    }
  }
}

// Writing the parent serializes simultaneous first binds and racing archive operations.
export async function storeResource(actor: ResourceActor, resource: SessionResource) {
  let result = resource

  await withTransaction(async (session) => {
    const parent = await moveLegacyLinks(
      {
        sessionId: actor.sessionId,
        userId: actor.userId,
        teamId: actor.teamId,
        archivedAt: { $exists: false },
      },
      session,
    )

    if (!parent) throw new AppError(404, 'not_found', 'Conversation not found')
    const identity = {
      conversationId: parent._id,
      sessionId: actor.sessionId,
      teamId: actor.teamId,
    }
    const stored = await resourceLinks().findOneAndUpdate(
      { ...identity, 'resource.key': resource.key },
      { $setOnInsert: { ...identity, resource } },
      { session, upsert: true, returnDocument: 'after' },
    )

    if (!stored) throw new Error('Missing linked resource after upsert')
    result = stored.resource
  })

  return result
}

type Parent = Pick<AgentConversation, '_id' | 'linkedResources'>

// Fills `linkedResources` from the rows, replacing whatever the document held.
export async function loadLinks(parents: Parent[]) {
  const byId = new Map<string, Parent>()

  for (const parent of parents) {
    if (!parent._id) continue
    parent.linkedResources = undefined
    byId.set(String(parent._id), parent)
  }
  if (!byId.size) return
  const ids = Array.from(byId.values(), (p) => p._id!)
  const links = await resourceLinks()
    .find({ conversationId: { $in: ids } })
    .sort({ _id: 1 })
    .toArray()

  for (const { conversationId, resource } of links) {
    const parent = byId.get(String(conversationId))

    if (!parent) continue
    parent.linkedResources ??= []
    parent.linkedResources.push(resource)
  }
}

export async function withLinks<T extends Parent | null>(conversation: T): Promise<T> {
  if (conversation) await loadLinks([conversation])

  return conversation
}

export async function linkSearch(teamId: string, search: string) {
  const pattern = new RegExp(escapeRegExp(search), 'i')
  const number = /^#?(\d{1,9})$/.exec(search)?.[1]
  const ids = await resourceLinks().distinct('conversationId', {
    teamId,
    $or: [
      { 'resource.title': pattern },
      ...(number ? [{ 'resource.number': Number(number) }] : []),
    ],
  })

  return [
    { title: pattern },
    { firstMessage: pattern },
    ...(ids.length ? [{ _id: { $in: ids } }] : []),
  ]
}
