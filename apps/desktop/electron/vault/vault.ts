// Vault for Desktop, as the CLI's `nuphos vault` (`apps/cli/src/vault.rs`).
// This app enrolls as a device of its own, and its private key never leaves
// the main process: the renderer gets fingerprints, names and the one value it
// asked for.

import { randomBytes } from 'node:crypto'
import os from 'node:os'

import { call } from '../atlas/client.ts'

import {
  MAX_VALUE,
  fingerprint,
  generateDeviceKey,
  open,
  publicKeyFromPrivate,
  seal,
  unwrap,
  validName,
  wrap,
} from './crypto.ts'
import { changeDevice, fail, forgetDevice, loadDevice, saveDevice } from './device-record.ts'

import type { VaultDevice, VaultItemSummary, VaultStatus } from '../../src/types/vault'

type RemoteDevice = {
  id: string
  name: string
  publicKey: string
  state: 'pending' | 'enrolled'
}
export type Item = { ciphertext: string; keys: { deviceId: string; wrapped: string }[] }
const devices = async () =>
  (await call<{ devices: RemoteDevice[] }>('GET', '/vault/devices')).devices
const item = async (name: string) =>
  (await call<{ item: Item }>('GET', `/vault/items/${name}`)).item

export function checkName(name: string): string {
  if (!validName(name))
    throw fail(
      'A name is up to 128 letters, digits, ".", "_" or "-", starting with a letter or digit.',
    )

  return name
}

/** This device as the vault knows it, or null when it is not in the vault. */
async function thisDevice(remote: RemoteDevice[]) {
  let device = await loadDevice()
  const known = remote.find((d) => d.id === device?.deviceId)

  if (!device || !known) return null
  const gone = (id: string) => !remote.some((d) => d.id === id)

  // A device that left the vault has to be compared again if it comes back.
  if (Object.keys(device.trusted ?? {}).some(gone))
    device = await changeDevice(device.deviceId, (now) => ({
      ...now,
      trusted: Object.fromEntries(Object.entries(now.trusted ?? {}).filter(([id]) => !gone(id))),
    }))

  return { ...device, privateKey: Buffer.from(device.privateKey, 'base64'), state: known.state }
}

export async function enrolledKey() {
  const mine = await thisDevice(await devices())

  if (mine?.state !== 'enrolled')
    throw fail('Approve this device from a device already in your vault first.')

  return mine
}

export function itemKey(name: string, found: Item, mine: { deviceId: string; privateKey: Buffer }) {
  const wrapped = found.keys.find((k) => k.deviceId === mine.deviceId)

  if (!wrapped) throw fail(`${name} is not shared with this device.`)

  return unwrap(wrapped.wrapped, name, mine.privateKey)
}

type Mine = NonNullable<Awaited<ReturnType<typeof thisDevice>>>

/** The key to seal to `d` with: this device's own, or the one the person compared here. */
function trustedKey(mine: Mine, d: RemoteDevice): Buffer | null {
  if (d.id === mine.deviceId) return publicKeyFromPrivate(mine.privateKey)

  return mine.trusted?.[d.id] === d.publicKey ? Buffer.from(d.publicKey, 'base64') : null
}

/** Wraps `key` for each of `deviceIds` that is enrolled, reusing the wraps `kept` has. */
async function wrapFor(
  name: string,
  key: () => Buffer,
  mine: Mine,
  deviceIds: string[],
  kept: Item['keys'],
) {
  const fresh = (d: RemoteDevice) => {
    const to = trustedKey(mine, d)

    if (!to)
      throw fail(
        `Compare the fingerprint of ${d.name} first: approve it under Devices in Settings → Vault.`,
      )

    return wrap(key(), name, to)
  }

  return (await devices())
    .filter((d) => d.state === 'enrolled' && deviceIds.includes(d.id))
    .map((d) => kept.find((k) => k.deviceId === d.id) ?? { deviceId: d.id, wrapped: fresh(d) })
}

export async function status(): Promise<VaultStatus> {
  const remote = await devices()
  const mine = await thisDevice(remote)

  return {
    thisDeviceId: mine?.deviceId ?? null,
    devices: remote.map((d): VaultDevice => ({
      id: d.id,
      name: d.name,
      // One enrolled elsewhere waits here too, until its key was compared on this device.
      state: mine?.state !== 'enrolled' || trustedKey(mine, d) ? d.state : 'pending',
      // This device's print comes from the key it holds, never from what
      // the backend returned, so a swapped key cannot show a matching one.
      fingerprint: fingerprint(
        d.id === mine?.deviceId
          ? publicKeyFromPrivate(mine.privateKey)
          : Buffer.from(d.publicKey, 'base64'),
      ),
    })),
  }
}

/**
 * Adds a computer this person manages to their vault (nuphos/nuphos#5016). It makes
 * its own key and waits for approval. Its key and fingerprint come through Nuphos, so
 * the most sensitive computers enroll over the person's own SSH instead.
 */
export async function addComputer(deviceId: string, teamId: string): Promise<VaultDevice> {
  const { device } = await call<{ device: RemoteDevice }>(
    'POST',
    `/teams/${encodeURIComponent(teamId)}/computers/${encodeURIComponent(deviceId)}/vault`,
    undefined,
    { retry: false },
  )

  return {
    id: device.id,
    name: device.name,
    state: device.state,
    fingerprint: fingerprint(Buffer.from(device.publicKey, 'base64')),
  }
}

let enrolling: Promise<VaultStatus> | null = null

/** Adds this device. The first one is trusted on first use; a later one waits for approval. */
export function enroll(): Promise<VaultStatus> {
  // A second click while the first is out joins it instead of adding a second device.
  enrolling ??= addThisDevice().finally(() => {
    enrolling = null
  })

  return enrolling
}

async function addThisDevice(): Promise<VaultStatus> {
  if (!(await thisDevice(await devices()))) {
    // Removed from the vault elsewhere: start over with a new key.
    await forgetDevice()
    const key = generateDeviceKey()
    const { device } = await call<{ device: RemoteDevice }>(
      'POST',
      '/vault/devices',
      { name: `${os.hostname()} (Desktop)`, publicKey: key.publicKey.toString('base64') },
      { retry: false },
    )

    // A device whose key was never kept could approve nobody: take it back out.
    await saveDevice({
      deviceId: device.id,
      privateKey: key.privateKey.toString('base64'),
    }).catch(async (err: unknown) => {
      await removeDevice(device.id).catch(() => null)
      throw err
    })
  }

  return status()
}

/**
 * Trusts the key whose fingerprint the person compared, and approves the device if it is
 * pending: a key swapped in since then is refused. It wraps nothing: the device gets items
 * as they are shared with it (nuphos/nuphos#5088).
 */
export async function approve(deviceId: string, confirmed: string): Promise<void> {
  const mine = await enrolledKey()
  const target = (await devices()).find((d) => d.id === deviceId)

  if (!target) throw fail('That device is no longer waiting for approval.')
  if (fingerprint(Buffer.from(target.publicKey, 'base64')) !== confirmed)
    throw fail('That device’s key changed since you compared it. Nothing was approved.')
  if (target.state === 'pending')
    await call('POST', `/vault/devices/${encodeURIComponent(deviceId)}/approve`, undefined, {
      retry: false,
    })
  await changeDevice(mine.deviceId, (now) => ({
    ...now,
    trusted: { ...now.trusted, [deviceId]: target.publicKey },
  }))
}

/** Items are not re-keyed: a removed device that kept a copy of a key can still open that copy. */
export async function removeDevice(deviceId: string): Promise<void> {
  await call('DELETE', `/vault/devices/${encodeURIComponent(deviceId)}`, undefined, {
    retry: false,
  })
  const mine = await loadDevice()

  if (mine?.deviceId === deviceId) await forgetDevice()
  else if (mine?.trusted?.[deviceId])
    await changeDevice(mine.deviceId, (now) => {
      const { [deviceId]: _, ...trusted } = now.trusted ?? {}

      return { ...now, trusted }
    })
}

export async function items(): Promise<VaultItemSummary[]> {
  return (await call<{ items: VaultItemSummary[] }>('GET', '/vault/items')).items
}

export async function getItem(name: string): Promise<string> {
  const mine = await enrolledKey()
  const found = await item(checkName(name))

  return open(itemKey(name, found, mine), name, found.ciphertext).toString('utf-8')
}

/** Saves a value under a new key for `ids`, also how one is rotated; `seen` as in `putItem`. */
export async function setItem(
  name: string,
  value: string,
  ids: string[],
  seen: string | null,
): Promise<void> {
  checkName(name)
  const mine = await enrolledKey()
  const plain = Buffer.from(value, 'utf-8')

  if (plain.length > MAX_VALUE)
    throw fail(`A vault item holds at most ${String(MAX_VALUE / 1024)} KiB.`)
  const key = randomBytes(32)

  await putItem(name, seal(key, name, plain), await wrapFor(name, () => key, mine, ids, []), seen)
}

/** `seen` is the item's `updatedAt` as last read, null for a new one: a changed item is refused. */
const putItem = (name: string, ciphertext: string, keys: Item['keys'], seen: string | null) =>
  call('PUT', `/vault/items/${name}`, { ciphertext, keys, updatedAt: seen }, { retry: false })

/** Shares an item with exactly `ids`; one left out keeps what it read until `setItem`. */
export async function shareItem(name: string, ids: string[], seen: string): Promise<void> {
  const mine = await enrolledKey()
  const found = await item(checkName(name))
  const keys = await wrapFor(name, () => itemKey(name, found, mine), mine, ids, found.keys)

  await putItem(name, found.ciphertext, keys, seen)
}

export async function deleteItem(name: string): Promise<void> {
  await call('DELETE', `/vault/items/${checkName(name)}`, undefined, { retry: false })
}
