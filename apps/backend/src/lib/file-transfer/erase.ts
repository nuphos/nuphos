import { ObjectId } from 'mongodb'

import { getStorageProvider } from '@/lib/storage'
import { fileTransferGroups, fileTransferItems } from '@/models/diagrams'

/**
 * Deletes every file the store holds for a team, before its 24 hours are over. The records go
 * last, so a call that failed on an object finds the rest when it is made again.
 */
export async function eraseTransfers(teamId: string): Promise<void> {
  const groups = await fileTransferGroups()
    .find({ teamId: new ObjectId(teamId) }, { projection: { _id: 1 } })
    .toArray()

  if (!groups.length) return
  const groupId = { $in: groups.map(({ _id }) => _id) }
  const provider = getStorageProvider(teamId)

  for await (const { bucket, region, objectKey: key } of fileTransferItems().find({ groupId }))
    await provider.deleteObject({ bucket, region, key })
  await fileTransferItems().deleteMany({ groupId })
  await fileTransferGroups().deleteMany({ _id: groupId })
}
