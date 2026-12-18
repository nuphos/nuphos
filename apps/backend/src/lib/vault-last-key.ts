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

/** Longer than a Box's kill takes, so no other write of the vault comes in during it. */
const DELETE_LOCK_MS = 120_000

/**
 * Runs `remove`, which deletes the computer, then drops it from every vault it was added to,
 * with the keys wrapped for it, so a deleted Box never counts as another device that still
 * opens an item. Both hold the lock of each of those vaults, so a concurrent delete or device
 * removal cannot take the other holder in between. Unless `force`, false and nothing run when
 * the computer holds the only key to an item; when `remove` throws, it keeps its keys. With
 * `force` nothing is checked, so no lock is taken and a busy vault never stops the delete.
 */
export async function retireComputerVaultKeys(
  userId: string,
  deviceId: string,
  remove: () => Promise<unknown>,
  { force = false }: { force?: boolean } = {},
): Promise<boolean> {
  const computer = { userId, deviceId }
  const owners: string[] = await devices().distinct('userId', { computer })
  // Takes each vault's lock in turn, then decides holding them all.
  const held = async ([owner, ...rest]: string[]): Promise<boolean> => {
    if (owner !== undefined && !force) return exclusive(owner, () => held(rest), DELETE_LOCK_MS)
    for (const owner of owners) {
      if (!force && (await holdsLastKeyIn(owner, computer))) return false
    }
    await remove()
    // Read again: a vault the computer was added to while it was being killed is dropped too.
    for (const owner of await devices().distinct('userId', { computer })) {
      const ids = (await devices().find({ userId: owner, computer }).toArray()).map(
        (doc) => doc._id,
      )

      await devices().deleteMany({ userId: owner, _id: { $in: ids } })
      await items().updateMany({ userId: owner }, { $pull: { keys: { deviceId: { $in: ids } } } })
    }

    return true
  }

  return held(owners)
}
