// The team key on Desktop (nuphos/nuphos#7145), as the CLI's `nuphos vault team`: this app's
// Vault device holds it, and its private key never leaves the main process. The renderer gets
// fingerprints and states, and the recovery code once, to show it.

import { call } from '../atlas/client.ts'

import { fingerprint, publicKeyFromPrivate } from './crypto.ts'
import { fail, loadDevice } from './device-record.ts'
import { deviceCode, unwrapTeamKey } from './team-key.ts'
import { accept, ownSecret } from './team-memory.ts'
import { holderOf, sameProof } from './team-proof.ts'
import { enrolledKey } from './vault.ts'

import type { TeamKeyBackup, TeamKeyRecipient, TeamKeyStatus } from '../../src/types/vault'
import type { Confirm, TeamKeys } from './team-proof.ts'

export type Recipient = {
  id: string
  userId: string
  deviceId: string
  name: string
  publicKey: string
  computer: boolean
  state: 'pending' | 'approved'
  /** Made with the newest version, for the device that got it. */
  holder?: string
  confirm?: Confirm
}
type State = {
  recipients: Recipient[]
  versions: { version: number; wraps: { recipientId: string; wrapped: string }[] }[]
  /** Ties every version to the newest. Null: an older app made that one. */
  link: string | null
  rotationRequired: boolean
  backup: TeamKeyBackup
}
/** The recovery key's device id, as the backend names it. */
export const RECOVERY = 'recovery'

export const base = (teamId: string) => `/teams/${encodeURIComponent(teamId)}/vault/team-key`
export async function state(teamId: string) {
  const found = await call<State>('GET', base(teamId))

  if ((found.link as unknown) === undefined)
    throw fail('Update the Nuphos server to use the team key on this device.')

  return found
}
export const send = <T>(method: string, teamId: string, path: string, body?: unknown) =>
  call<T>(method, `${base(teamId)}${path}`, body, { retry: false })

export const keyOf = (r: { publicKey: string }) => Buffer.from(r.publicKey, 'base64')

/** This device, with the public half of the key it holds: never the one the backend lists. */
export async function ownDevice() {
  const mine = await enrolledKey()

  return { ...mine, publicKey: publicKeyFromPrivate(mine.privateKey) }
}
export type Own = Awaited<ReturnType<typeof ownDevice>>

/** Every version as the backend hands it to this device, not checked yet. */
export function unwrapOwn(teamId: string, { recipients, versions }: State, mine: Own) {
  const own = recipients.find((r) => r.deviceId === mine.deviceId && r.state === 'approved')

  if (!own) throw fail('This device does not hold the team key yet.')
  const keys = new Map(
    versions.map((v) => {
      const wrapped = v.wraps.find((w) => w.recipientId === own.id)

      if (!wrapped) throw fail('This device does not hold every version of the team key.')

      return [v.version, unwrapTeamKey(wrapped.wrapped, teamId, v.version, mine.privateKey)]
    }),
  )

  return { own, keys }
}

/** Every version's key, by number, opened with this device's key and checked by it. */
export async function teamKeys(teamId: string, found?: State): Promise<Map<number, Buffer>> {
  const mine = await ownDevice()
  const current = found ?? (await state(teamId))
  const { own, keys } = unwrapOwn(teamId, current, mine)

  await accept(teamId, mine, keys, current.link, own.confirm)

  return keys
}

function kindOf(r: Recipient): TeamKeyRecipient['kind'] {
  if (r.deviceId === RECOVERY) return 'recovery'

  return r.computer ? 'computer' : 'device'
}

export async function teamStatus(teamId: string): Promise<TeamKeyStatus> {
  const found = await state(teamId)
  const device = await loadDevice()
  const mine = found.recipients.find((r) => r.deviceId === device?.deviceId)
  // Holding it means opening and checking every version, not what the backend says about this device.
  const keys =
    mine?.state === 'approved' && found.versions.length
      ? await teamKeys(teamId, found).catch(() => null)
      : null
  const own = device && publicKeyFromPrivate(Buffer.from(device.privateKey, 'base64'))

  return {
    thisRecipientId: mine?.id ?? null,
    holds: keys !== null,
    code:
      device && own && mine?.state === 'pending'
        ? deviceCode(own, await ownSecret(device.deviceId, teamId))
        : null,
    version: found.versions.at(-1)?.version ?? null,
    unlinked: found.versions.length > 0 && !found.link,
    rotationRequired: found.rotationRequired,
    backup: found.backup,
    recipients: found.recipients.map((r) => ({
      id: r.id,
      userId: r.userId,
      name: r.name,
      kind: kindOf(r),
      state: r.state,
      keeps: keys !== null && holdsNewest(keys, teamId, r),
      // As in `status`, this device's print comes from the key it holds.
      fingerprint: fingerprint(r.id === mine?.id && own ? own : keyOf(r)),
    })),
  }
}

/** Whether a holder of the newest version vouched for this recipient's key. */
export const holdsNewest = (keys: TeamKeys, teamId: string, r: Recipient) =>
  r.state === 'approved' && sameProof(holderOf(keys, teamId, keyOf(r)), r.holder)

/** Asks for the team key for this device, or for `deviceId`: a computer's Vault device this person manages. */
export async function teamJoin(teamId: string, deviceId?: string): Promise<void> {
  await send('POST', teamId, '/recipients', {
    deviceId: deviceId ?? (await enrolledKey()).deviceId,
  })
}
