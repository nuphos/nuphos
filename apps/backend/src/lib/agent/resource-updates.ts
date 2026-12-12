import { agentConversations, resourceLinks } from './db'

import type { SessionResource } from './session-resources'
import type { ObjectId } from 'mongodb'

export function linkFields(prefix: string, fields: Partial<SessionResource>) {
  return Object.fromEntries(Object.entries(fields).map(([field, value]) => [prefix + field, value]))
}

// Write the legacy array first. A concurrent migration either copies the change
// or finishes first, in which case the second write reaches the new row.
export async function updateLinkedPull(
  ids: ObjectId[],
  key: string,
  fields: Partial<SessionResource>,
) {
  await agentConversations().updateMany(
    { _id: { $in: ids }, 'linkedResources.key': key },
    { $set: linkFields('linkedResources.$[resource].', fields) },
    { arrayFilters: [{ 'resource.key': key }] },
  )
  await resourceLinks().updateMany(
    { conversationId: { $in: ids }, 'resource.key': key },
    { $set: linkFields('resource.', fields) },
  )
}
