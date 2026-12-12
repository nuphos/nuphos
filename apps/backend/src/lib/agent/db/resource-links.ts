import { config } from '@/config'
import { db, withTransaction } from '@/lib/db'
import { AppError } from '@/lib/errors'

import { agentConversations, escapeRegExp } from './shared'

import type { AgentConversation } from './shared'
import type { ResourceActor, SessionResource } from '../session-resources'
import type { ObjectId } from 'mongodb'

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

// Move the old array and insert the new binding in the same transaction. Writing
// the parent serializes simultaneous first binds and racing archive operations.
export async function storeResource(actor: ResourceActor, resource: SessionResource) {
  let result = resource
  const scope = {
    sessionId: actor.sessionId,
    userId: actor.userId,
    teamId: actor.teamId,
    archivedAt: { $exists: false },
  }

  // Phase one keeps every link visible to a legacy replica. A concurrent
  // migration wins atomically and this writer then follows the parent's marker.
  if (!config.migrateResourceLinks) {
    const legacy = await agentConversations().findOneAndUpdate(
      {
        ...scope,
        resourceLinkRevision: { $exists: false },
        'linkedResources.key': { $ne: resource.key },
      },
      { $push: { linkedResources: resource } },
      { projection: { _id: 1 } },
    )

    if (legacy) return resource
    const parent = await agentConversations().findOne(scope, {
      projection: { linkedResources: 1, resourceLinkRevision: 1 },
    })
    const duplicate = parent?.linkedResources?.find((entry) => entry.key === resource.key)

    if (duplicate) return duplicate
    if (!parent?.resourceLinkRevision)
      throw new AppError(404, 'not_found', 'Conversation not found')
  }

  await withTransaction(async (session) => {
    const parent = await agentConversations().findOneAndUpdate(
      {
        ...scope,
        ...(config.migrateResourceLinks ? {} : { resourceLinkRevision: { $exists: true } }),
      },
      { $inc: { resourceLinkRevision: 1 }, $unset: { linkedResources: '' } },
      { session, returnDocument: 'before', projection: { linkedResources: 1 } },
    )

    if (!parent) throw new AppError(404, 'not_found', 'Conversation not found')
    const identity = {
      conversationId: parent._id,
      sessionId: actor.sessionId,
      teamId: actor.teamId,
    }

    if (parent.linkedResources?.length) {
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

type Parent = Pick<
  AgentConversation,
  '_id' | 'sessionId' | 'resourceLinkRevision' | 'linkedResources'
>

export async function loadLinks(parents: Parent[]) {
  const byId = new Map<string, Parent>()
  const seen = new Map<string, Set<string>>()

  for (const parent of parents) {
    if (parent.resourceLinkRevision && parent._id) {
      const id = parent._id.toHexString()

      byId.set(id, parent)
      seen.set(id, new Set(parent.linkedResources?.map((link) => link.key)))
    }
  }
  if (!byId.size) return
  const ids = Array.from(byId.values(), (p) => p._id!)
  const links = resourceLinks()
    .find({ conversationId: { $in: ids } })
    .sort({ _id: 1 })

  for await (const { conversationId, resource } of links) {
    const parent = byId.get(conversationId.toHexString())

    const keys = seen.get(conversationId.toHexString())

    if (!parent || !keys || keys.has(resource.key)) continue
    keys.add(resource.key)
    parent.linkedResources ??= []
    parent.linkedResources.push(resource)
  }
}

export async function withLinks<T extends Parent | null>(conversation: T): Promise<T> {
  if (conversation?.resourceLinkRevision) await loadLinks([conversation])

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
    { 'linkedResources.title': pattern },
    ...(number ? [{ 'linkedResources.number': Number(number) }] : []),
    ...(ids.length ? [{ _id: { $in: ids } }] : []),
  ]
}
