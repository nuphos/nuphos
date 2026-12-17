// Whether deleting a computer would lose a vault item: deleting a Box refuses it, as removing
// the vault device itself does.

import { devices, exclusive, items } from '@/lib/vault'

/** Whether some vault has an item only the computer's key opens, which deleting it would lose. */
export async function computerHoldsLastKey(userId: string, deviceId: string): Promise<boolean> {
  // Matched whole, so in this field order.
  const computer = { userId, deviceId }

  for (const owner of await devices().distinct('userId', { computer })) {
    const own: string[] = []
    const others: string[] = []

    for (const doc of await devices().find({ userId: owner, state: 'enrolled' }).toArray()) {
      if (doc.computer?.userId === userId && doc.computer.deviceId === deviceId) own.push(doc._id)
      else others.push(doc._id)
    }
    // As removeVaultDevice checks, but only items this computer opens: one no device opens
    // is lost already and does not hold the computer.
    const query = { userId: owner, 'keys.deviceId': { $in: own, $nin: others } }

    if (own.length && (await items().countDocuments(query, { limit: 1 }))) return true
  }

  return false
}

/**
 * Removes the computer from every vault it was added to, with the keys wrapped for it, so a
 * deleted Box never counts as another device that still opens an item.
 */
export async function retireComputerVaultKeys(userId: string, deviceId: string): Promise<void> {
  const computer = { userId, deviceId }

  for (const owner of await devices().distinct('userId', { computer })) {
    await exclusive(owner, async () => {
      const ids = (await devices().find({ userId: owner, computer }).toArray()).map(
        (doc) => doc._id,
      )

      await devices().deleteMany({ userId: owner, _id: { $in: ids } })
      await items().updateMany(
        { userId: owner },
        { $pull: { keys: { deviceId: { $in: ids } } } },
      )
    })
  }
}
