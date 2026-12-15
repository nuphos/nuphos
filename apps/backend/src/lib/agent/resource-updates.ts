import { resourceLinks } from './db'

import type { SessionResource } from './session-resources'
import type { ObjectId } from 'mongodb'

export function linkFields(prefix: string, fields: Partial<SessionResource>) {
  return Object.fromEntries(Object.entries(fields).map(([field, value]) => [prefix + field, value]))
}

export async function updateLinkedPull(
  ids: ObjectId[],
  key: string,
  fields: Partial<SessionResource>,
) {
  await resourceLinks().updateMany(
    { conversationId: { $in: ids }, 'resource.key': key },
    { $set: linkFields('resource.', fields) },
  )
}
