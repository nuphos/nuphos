import { decryptZeaburToken } from '@/lib/byos/secrets'
import { discoverZeaburIdentities } from '@/lib/byos/zeabur'
import { teamByosBindings } from '@/models'

import type { ZeaburProviderBinding } from '@/models'
import type { ObjectId } from 'mongodb'

export async function listZeaburProviderBindings(
  teamId: ObjectId,
): Promise<ZeaburProviderBinding[]> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { zeaburProviders: 1 } },
  )

  return doc?.zeaburProviders ?? []
}

function zeaburIdentitiesEqual(
  a: ZeaburProviderBinding['identities'],
  b: ZeaburProviderBinding['identities'],
): boolean {
  if (a.length !== b.length) return false

  return a.every((identity, index) => {
    const other = b[index]

    return (
      other &&
      identity.zeaburId === other.zeaburId &&
      identity.kind === other.kind &&
      identity.name === other.name
    )
  })
}

export async function syncZeaburProviderBindings(
  teamId: ObjectId,
  options: { minIntervalMs?: number; fallbackOnError?: boolean } = {},
): Promise<ZeaburProviderBinding[]> {
  const bindings = await listZeaburProviderBindings(teamId)

  if (bindings.length === 0) return []

  const now = new Date()
  const synced = await Promise.all(
    bindings.map(async (binding) => {
      if (
        options.minIntervalMs &&
        binding.lastSyncedAt &&
        now.getTime() - binding.lastSyncedAt.getTime() < options.minIntervalMs
      ) {
        return binding
      }
      let identities: ZeaburProviderBinding['identities']

      try {
        identities = await discoverZeaburIdentities(decryptZeaburToken(binding.encryptedToken))
      } catch (err) {
        if (options.fallbackOnError) return binding
        throw err
      }
      // Saved one binding at a time, so a sync can't undo a change made to who
      // may use a connection, or bring a removed one back.
      if (options.minIntervalMs || !zeaburIdentitiesEqual(binding.identities ?? [], identities)) {
        await teamByosBindings().updateOne(
          { _id: teamId, 'zeaburProviders.id': binding.id },
          {
            $set: {
              'zeaburProviders.$.identities': identities,
              'zeaburProviders.$.lastSyncedAt': now,
              updatedAt: now,
            },
          },
        )
      }

      return { ...binding, identities, lastSyncedAt: now }
    }),
  )

  return synced
}
