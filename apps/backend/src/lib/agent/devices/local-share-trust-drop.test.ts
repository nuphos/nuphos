import { expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

const filters: unknown[] = []
const collection = {
  deleteMany: async (filter: unknown) => {
    filters.push(filter)

    return { deletedCount: 1 }
  },
}

useDb({ db: () => ({ collection: () => collection }) })

const { dropDeviceShareTrusts } = await import('./local-share-trust')

test('removing a computer from one team keeps the other teams’ trusts; a deleted one loses all', async () => {
  await dropDeviceShareTrusts('owner', 'mac', 'team')
  await dropDeviceShareTrusts('owner', 'mac')

  expect(filters).toEqual([
    { ownerId: 'owner', deviceId: 'mac', teamId: 'team' },
    { ownerId: 'owner', deviceId: 'mac' },
  ])
})
