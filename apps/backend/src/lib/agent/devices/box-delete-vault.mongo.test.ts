// Deleting a Box against a real Vault: an item only the Box opens is never lost with it.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { closeDb, connectDb, db } from '@/lib/db'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useBoxInstabox } from '@/lib/test/doubles/box-instabox'
import {
  addVaultDevice,
  approveVaultDevice,
  devices,
  getVaultItem,
  putVaultItem,
} from '@/lib/vault'

import { deleteBox } from './box-delete'

const KEY = Buffer.alloc(32, 1).toString('base64')
const vaultLocks = () => db().collection<{ _id: string; token: string; until: Date }>('vault_locks')
const killed: string[] = []

const pausing = new Set<string>()
/** Runs while the Box is being killed. */
const joining = new Map<string, () => Promise<unknown>>()

useBoxInstabox({
  destroyBox: async (_userId: string, deviceId: string) => {
    if (pausing.has(deviceId)) throw new Error('still pausing')
    await joining.get(deviceId)?.()
    killed.push(deviceId)

    return true
  },
})
useAgentDeviceStore({
  getAgentDevice: () => Promise.resolve(null),
  revokeAgentDeviceCredential: () => Promise.resolve(false),
  deleteAgentDevice: () => Promise.resolve(true),
})

/** A vault with one item shared only with the given Boxes, each added from afar. */
async function sharedWith(...boxes: { userId: string; deviceId: string }[]) {
  const user = randomUUID()
  const ids: string[] = []

  await addVaultDevice(user, 'laptop', KEY)
  for (const box of boxes) {
    const added = await addVaultDevice(user, box.deviceId, KEY, box)

    await approveVaultDevice(user, added.id)
    ids.push(added.id)
  }
  await putVaultItem(
    user,
    'token',
    'c1',
    ids.map((deviceId) => ({ deviceId, wrapped: `w-${deviceId}` })),
    null,
  )

  return user
}

const holders = async (user: string) =>
  (await getVaultItem(user, 'token')).keys.map((key) => key.deviceId)

describe.skipIf(!process.env.TEST_MONGODB_URI)('deleting a Box with a Vault key', () => {
  beforeAll(async () => {
    await connectDb()
  })
  afterAll(async () => {
    await closeDb()
  })

  test('a Box holding the only key to an item is refused and keeps running', async () => {
    const box = { userId: randomUUID(), deviceId: randomUUID() }
    const user = await sharedWith(box)

    await expect(deleteBox(box.userId, box.deviceId)).rejects.toMatchObject({
      status: 409,
      code: 'vault_last_device',
    })
    expect(killed).not.toContain(box.deviceId)
    expect(await holders(user)).toHaveLength(1)
  })

  test('of two Boxes sharing an item, deleting both keeps the last one', async () => {
    const first = { userId: randomUUID(), deviceId: randomUUID() }
    const second = { userId: first.userId, deviceId: randomUUID() }
    const user = await sharedWith(first, second)

    await deleteBox(first.userId, first.deviceId)
    await expect(deleteBox(second.userId, second.deviceId)).rejects.toMatchObject({ status: 409 })
    expect(killed).not.toContain(second.deviceId)
    expect(await holders(user)).toHaveLength(1)
  })

  test('two Boxes deleted at once never both go', async () => {
    const first = { userId: randomUUID(), deviceId: randomUUID() }
    const second = { userId: first.userId, deviceId: randomUUID() }
    const user = await sharedWith(first, second)
    const results = await Promise.allSettled([
      deleteBox(first.userId, first.deviceId),
      deleteBox(second.userId, second.deviceId),
    ])

    // One goes; the other is refused as the last holder, or as the vault being busy.
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(await holders(user)).toHaveLength(1)
  })

  test('a machine that cannot be deleted yet keeps its Vault keys', async () => {
    const first = { userId: randomUUID(), deviceId: randomUUID() }
    const second = { userId: first.userId, deviceId: randomUUID() }
    const user = await sharedWith(first, second)

    pausing.add(first.deviceId)
    await expect(deleteBox(first.userId, first.deviceId)).rejects.toThrow('still pausing')
    expect(await holders(user)).toHaveLength(2)
  })

  test('a vault the Box joins while it is being killed loses it too', async () => {
    const box = { userId: randomUUID(), deviceId: randomUUID() }
    const late = randomUUID()

    await addVaultDevice(late, 'laptop', KEY)
    joining.set(box.deviceId, () => addVaultDevice(late, box.deviceId, KEY, box))
    await deleteBox(box.userId, box.deviceId, { force: true })
    expect(await devices().countDocuments({ userId: late, computer: box })).toBe(0)
  })

  test("a deleted team's Box goes even while its vault is busy", async () => {
    const box = { userId: randomUUID(), deviceId: randomUUID() }
    const user = await sharedWith(box)

    await vaultLocks().insertOne({ _id: user, token: 'busy', until: new Date(Date.now() + 60_000) })
    expect(await deleteBox(box.userId, box.deviceId, { force: true })).toBe(true)
    expect(killed).toContain(box.deviceId)
    expect(await holders(user)).toEqual([])
    await vaultLocks().deleteOne({ _id: user })
  })
})
