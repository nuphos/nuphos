import { publicMetadata } from './instance-entries.ts'
import { claudeTokens, readClaudeToken } from './vault-token.ts'

import type { InstanceControllers } from './instance-controllers.ts'
import type { VaultRef } from './vault-token.ts'

type Body = { instanceId?: unknown; vault?: unknown }

/** Vault requests about added agents, kept apart from their lifecycle. */
export function vaultRequest(
  instances: InstanceControllers,
  method: 'vaultTokens' | 'useVaultToken',
  request: object,
  userId: string,
) {
  return method === 'vaultTokens'
    ? vaultTokens(instances, request)
    : signInWithVault(instances, request, userId)
}

/**
 * The Claude Code tokens shared with this computer, and the one `instanceId` signs in with. A
 * host that cannot read the Vault is in none, so nothing is shared with it.
 */
async function vaultTokens(instances: InstanceControllers, body: Body) {
  const { vault } = instances.deps
  const entry =
    typeof body.instanceId === 'string' ? instances.entries.get(body.instanceId) : undefined
  const shared = vault ? await claudeTokens(vault) : { vaults: [], tokens: [] }

  return { vault: { ...shared, current: entry?.metadata.vault ?? null } }
}

/**
 * Signs a Claude Code agent in with a token shared with this computer, or, with null, lets it
 * sign in with its own login again. Only the reference is kept: each start reads the token.
 */
async function signInWithVault(instances: InstanceControllers, body: Body, userId: string) {
  const entry =
    typeof body.instanceId === 'string' ? instances.entries.get(body.instanceId) : undefined

  if (!entry || entry.metadata.provider !== 'claude-code')
    throw new Error('Runtime instance not found')
  const ref = body.vault as Partial<VaultRef> | null
  const chosen =
    ref && typeof ref.owner === 'string' && typeof ref.item === 'string'
      ? { owner: ref.owner, item: ref.item }
      : undefined
  const { vault } = instances.deps

  if (ref !== null && !chosen) throw new Error('Invalid Vault token')
  if (chosen && !(vault && (await readClaudeToken(vault, chosen))))
    throw new Error('This token is not shared with this computer')
  const { vault: _previous, ...metadata } = entry.metadata

  entry.metadata = chosen ? { ...metadata, vault: chosen } : metadata
  instances.persist(userId)
  await entry.starting?.catch(() => {})
  await entry.controller.refresh(true)
  if (chosen && !(await instances.settle(entry, false)))
    throw new Error('The runtime is not signed in yet')

  return { instance: publicMetadata(entry.metadata) }
}
