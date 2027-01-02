import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../../api'
import { useCurrentUser } from '../../../hooks/useCurrentUser'
import { queryKeys } from '../../../lib/query/keys'
import { vaultItemsQuery, vaultStatusQuery } from '../../../lib/query/vault'

const VAULT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/**
 * Keeps a secret typed into a card in the person's own Vault too, when they tick it. It is
 * encrypted by this app, and by default only this computer can read it. The Vault is not
 * read before the box is ticked.
 */
export function useSecretVault(secretName: string) {
  const queryClient = useQueryClient()
  const userId = useCurrentUser()?.id ?? ''
  const [on, setOn] = useState(false)
  const [name, setName] = useState(secretName)
  const [picked, setPicked] = useState<string[] | null>(null)
  const status = useQuery({ ...vaultStatusQuery(userId), enabled: on })
  const thisDevice = status.data?.devices.find((d) => d.id === status.data.thisDeviceId)
  const enrolled = thisDevice?.state === 'enrolled'
  const items = useQuery({ ...vaultItemsQuery(userId), enabled: on && enrolled })
  const taken = Boolean(items.data?.some((item) => item.name === name.trim()))
  const invalid = !VAULT_NAME.test(name.trim())
  const deviceIds = picked ?? (thisDevice ? [thisDevice.id] : [])

  return {
    offered: Boolean(userId),
    on,
    setOn,
    name,
    setName,
    taken,
    invalid,
    deviceIds,
    setPicked,
    devices: status.data?.devices ?? [],
    thisDevice,
    enrolled,
    failed: status.isError || items.isError,
    loading: status.isPending,
    /** Whether the secret can be sent: nothing to save, or everything needed to save it. */
    ready: !on || (enrolled && items.isSuccess && !taken && !invalid),
    async save(value: string) {
      try {
        // As a new item: a name taken since the list was read is refused, never replaced.
        await api.vaultSet(name.trim(), value, deviceIds, null)
      } finally {
        void queryClient.invalidateQueries({ queryKey: queryKeys.vaultItems(userId) })
      }
    },
  }
}
