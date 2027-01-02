// This app's own record as a device in the vault, private key included: one for each
// account, and it never leaves the main process.

import fs from 'node:fs/promises'
import path from 'node:path'

import { signedIn } from '../account-request.ts'
import { buildAtlasError } from '../atlas/error.ts'
import { keychainFor, secureStorageEnabled } from '../auth/token-store.ts'
import { readYaml, writeYaml } from '../auth/yaml-file.ts'
import { DESKTOP_CONFIG_PATH } from '../cli-config-path.ts'

import type { TeamMemory } from './team-memory.ts'

export type Device = {
  deviceId: string
  privateKey: string
  /** The public keys the person compared here, by device id: items are sealed only to these. */
  trusted?: Record<string, string>
  /** What it remembers of each team's key. */
  teams?: Record<string, TeamMemory>
}

/** A failure worth showing as written: the toast shows only errors with a code. */
export const fail = (message: string) => buildAtlasError(message, 'vault_desktop')

/** This app's own item: the CLI's is `ai.nuphos.vault.device`, so neither asks for the other's. */
const keychain = keychainFor('ai.nuphos.desktop.vault')

async function account() {
  const { api, userId } = await signedIn()

  if (!userId) throw fail('Sign in again to use the vault.')

  return {
    item: `${userId}@${api}`,
    file: path.join(path.dirname(DESKTOP_CONFIG_PATH), `vault-${userId}.yaml`),
  }
}

// Where the packaged app keeps the session token, it keeps the key; a dev
// build keeps it in a file only this user can read.
export async function loadDevice(): Promise<Device | null> {
  const { item, file } = await account()

  if (secureStorageEnabled()) {
    const stored = await keychain.get(item)

    return stored ? (JSON.parse(stored) as Device) : null
  }
  const stored = await readYaml<Partial<Device>>(file)

  return stored?.deviceId && stored.privateKey ? (stored as Device) : null
}

export async function saveDevice(device: Device): Promise<void> {
  const { item, file } = await account()

  if (secureStorageEnabled()) await keychain.set(item, JSON.stringify(device))
  else await writeYaml(file, device)
}

let writing: Promise<unknown> = Promise.resolve()

/** Changes this device's record. One at a time: teams and trusted devices share it. */
export function changeDevice(deviceId: string, change: (now: Device) => Device): Promise<Device> {
  const write = writing.then(async () => {
    const device = await loadDevice()

    if (device?.deviceId !== deviceId) throw fail('This device is no longer in your vault.')
    const next = change(device)

    if (next !== device) await saveDevice(next)

    return next
  })

  writing = write.catch(() => {})

  return write
}

export async function forgetDevice(): Promise<void> {
  const { item, file } = await account()

  if (secureStorageEnabled()) await keychain.delete(item).catch(() => null)
  else await fs.rm(file, { force: true })
}
