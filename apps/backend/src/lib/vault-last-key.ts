// Whether deleting a computer would lose a vault item: deleting a Box refuses it, as removing
// the vault device itself does.

import { devices, exclusive, items } from '@/lib/vault'

import type { Computer } from '@/lib/vault'

/** Whether the owner's vault has an item only the computer's key opens. */
async function holdsLastKeyIn(owner: string, computer: Computer): Promise<boolean> {
  const own: string[] = []
  const others: string[] = []

  for (const doc of await devices().find({ userId: owner, state: 'enrolled' }).toArray()) {
    if (doc.computer?.userId === computer.userId && doc.computer.deviceId === computer.deviceId)
      own.push(doc._id)
    else others.push(doc._id)
  }
  // As removeVaultDevice checks, but only items this computer opens: one no device opens
  // is lost already and does not hold the computer.
  const query = { userId: owner, 'keys.deviceId': { $in: own, $nin: others } }

  return own.length > 0 && (await items().countDocuments(query, { limit: 1 })) > 0
}

/** Whether some vault has an item only the computer's key opens, which deleting it would lose. */
export async function computerHoldsLastKey(userId: string, deviceId: string): Promise<boolean> {
  // Matched whole, so in this field order.
  const computer = { userId, deviceId }

  for (const owner of await devices().distinct('userId', { computer })) {
    if (await holdsLastKeyIn(owner, computer)) return true
  }

  return false
}

/**
 * Removes the computer from every vault it was added to, with the keys wrapped for it, so a
 * deleted Box never counts as another device that still opens an item. Unless `force`, false
 * and nothing removed when it holds the only key to an item: checked again under each vault's
 * lock, so a concurrent delete or device removal cannot take the other holder in between.
 */
export async function retireComputerVaultKeys(
  userId: string,
  deviceId: string,
  { force = false }: { force?: boolean } = {},
): Promise<boolean> {
  const computer = { userId, deviceId }

  // Checked across every vault first, so a refusal rarely leaves some vaults already done.
  if (!force && (await computerHoldsLastKey(userId, deviceId))) return false
  for (const owner of await devices().distinct('userId', { computer })) {
    const retired = await exclusive(owner, async () => {
      if (!force && (await holdsLastKeyIn(owner, computer))) return false
      const ids = (await devices().find({ userId: owner, computer }).toArray()).map(
        (doc) => doc._id,
      )

      await devices().deleteMany({ userId: owner, _id: { $in: ids } })
      await items().updateMany({ userId: owner }, { $pull: { keys: { deviceId: { $in: ids } } } })

      return true
    })

    if (!retired) return false
  }

  return true
}
