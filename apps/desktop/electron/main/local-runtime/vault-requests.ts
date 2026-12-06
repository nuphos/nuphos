import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { userDir } from './controller-types.ts'
import { publicMetadata } from './instance-entries.ts'
import { claudeTokens, readClaudeToken, readVaultRef, writeVaultRef } from './vault-token.ts'

import type { InstanceControllers } from './instance-controllers.ts'
import type { VaultRef } from './vault-token.ts'

const VAULT_METHODS = ['vaultTokens', 'useVaultToken', 'vaultList', 'vaultGet'] as const

type VaultMethod = (typeof VAULT_METHODS)[number]

export const isVaultMethod = (method: unknown): method is VaultMethod =>
  VAULT_METHODS.includes(method as VaultMethod)

// As the backend checks them: neither leaves the directory its file is written to, and an
// owner has no dot, so `owner.item` names one item only.
const OWNER = /^\w[\w-]{0,63}$/
const ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

type Body = { instanceId?: unknown; vault?: unknown }

/** Vault requests about this computer's agents, kept apart from their lifecycle. */
export function vaultRequest(
  instances: InstanceControllers,
  method: VaultMethod,
  request: object,
  userId: string,
) {
  if (method === 'vaultList') return vaultList(instances)
  if (method === 'vaultGet') return vaultGet(instances, request)

  return method === 'vaultTokens'
    ? vaultTokens(instances, request, userId)
    : signInWithVault(instances, request, userId)
}

/** Every item shared with this computer, by owner and name; never a value. */
async function vaultList(instances: InstanceControllers) {
  const { vault } = instances.deps

  return { shared: vault ? await vault.list() : { vaults: [], items: [] } }
}

let vaultDir: string | null = null

/**
 * Opens one item shared with this computer, with its own key, into a file only this OS user
 * can read, and answers the file's path: the value stays on this computer.
 */
async function vaultGet(instances: InstanceControllers, body: Body) {
  const { owner, item } = (body.vault ?? {}) as Partial<VaultRef>
  const { vault } = instances.deps

  if (
    typeof owner !== 'string' ||
    typeof item !== 'string' ||
    !OWNER.test(owner) ||
    !ITEM.test(item)
  )
    throw new Error('Invalid Vault item')
  if (!vault) throw new Error('This computer is not in a vault')
  const value = await vault.read({ owner, item }).catch(() => null)

  if (value === null) throw new Error('This item is not shared with this computer')
  if (!vaultDir) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nuphos-vault-'))

    process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
    vaultDir = dir
  }
  const file = path.join(vaultDir, `${owner}.${item}`)

  writeFileSync(file, value, { mode: 0o600 })

  return { path: file }
}

/** The user directory of the Claude Code agent `instanceId` names, or the computer's own. */
function agentDir(instances: InstanceControllers, body: Body, userId: string) {
  if (body.instanceId === undefined) return { dir: userDir(instances.deps.dataDir(), userId) }
  const entry =
    typeof body.instanceId === 'string' ? instances.entries.get(body.instanceId) : undefined

  if (entry?.metadata.provider !== 'claude-code') return null

  return { dir: userDir(instances.instanceDir(entry.metadata.instanceId), userId), entry }
}

/**
 * The Claude Code tokens shared with this computer, and the one the agent signs in with now. A
 * host that cannot read the Vault is in none, so nothing is shared with it.
 */
async function vaultTokens(instances: InstanceControllers, body: Body, userId: string) {
  const { vault } = instances.deps
  const agent = agentDir(instances, body, userId)
  const shared = vault ? await claudeTokens(vault) : { vaults: [], tokens: [] }

  return { vault: { ...shared, current: (agent && readVaultRef(agent.dir)) ?? null } }
}

/**
 * Signs a Claude Code agent, the computer's own or an added one, in with a token shared with
 * this computer, or, with null, lets it sign in with its own login again. Only the reference is
 * kept: each start reads the token.
 */
async function signInWithVault(instances: InstanceControllers, body: Body, userId: string) {
  const agent = agentDir(instances, body, userId)

  if (!agent) throw new Error('Runtime instance not found')
  const ref = body.vault as Partial<VaultRef> | null
  const chosen =
    ref && typeof ref.owner === 'string' && typeof ref.item === 'string'
      ? { owner: ref.owner, item: ref.item }
      : undefined
  const { vault } = instances.deps

  if (ref !== null && !chosen) throw new Error('Invalid Vault token')
  if (chosen && !(vault && (await readClaudeToken(vault, chosen))))
    throw new Error('This token is not shared with this computer')
  writeVaultRef(agent.dir, chosen ?? null)
  const { entry } = agent

  if (!entry) {
    const { refreshDefault, agents } = instances.defaults

    await refreshDefault?.('claude-code', true)
    const cli = agents?.['claude-code'].cli

    if (chosen && !(cli?.installed && cli.loggedIn))
      throw new Error('The runtime is not signed in yet')

    return {}
  }
  await entry.starting?.catch(() => {})
  await entry.controller.refresh(true)
  if (chosen && !(await instances.settle(entry, false)))
    throw new Error('The runtime is not signed in yet')

  return { instance: publicMetadata(entry.metadata) }
}
