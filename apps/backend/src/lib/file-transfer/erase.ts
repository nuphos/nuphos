import { ObjectId } from 'mongodb'

import { mapPool } from '@/lib/concurrency'
import { getStorageProvider } from '@/lib/storage'
import { fileTransferGroups, fileTransferItems } from '@/models/diagrams'

/** Objects deleted at once: a team with thousands of files is done while the request waits. */
const AT_ONCE = 32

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
  const items = await fileTransferItems().find({ groupId }).toArray()

  await mapPool(items, AT_ONCE, ({ bucket, region, objectKey: key }) =>
    provider.deleteObject({ bucket, region, key }),
  )
  await fileTransferItems().deleteMany({ groupId })
  await fileTransferGroups().deleteMany({ _id: groupId })
}
