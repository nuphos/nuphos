// The team key on Desktop (nuphos/nuphos#7145), as the CLI's `nuphos vault team`: this app's
// Vault device holds it, and its private key never leaves the main process. The renderer gets
// fingerprints and states, and the recovery code once, to show it.

import { signedIn } from '../account-request.ts'
import { call } from '../atlas/client.ts'

import { fingerprint, publicKeyFromPrivate } from './crypto.ts'
import {
  newRecoveryCode,
  nextVersion,
  recoveryKeys,
  unwrapTeamKey,
  wrapTeamKey,
} from './team-key.ts'
import { enrolledKey, fail, loadDevice } from './vault.ts'

import type { TeamKeyBackup, TeamKeyRecipient, TeamKeyStatus } from '../../src/types/vault'

type Recipient = {
  id: string
  userId: string
  deviceId: string
  name: string
  publicKey: string
  computer: boolean
  state: 'pending' | 'approved'
}
type State = {
  recipients: Recipient[]
  versions: { version: number; wraps: { recipientId: string; wrapped: string }[] }[]
  rotationRequired: boolean
  backup: TeamKeyBackup
}
type Recovery = { id: string; publicKey: string; wraps: { version: number; wrapped: string }[] }

/** The recovery key's device id, as the backend names it. */
const RECOVERY = 'recovery'

const base = (teamId: string) => `/teams/${encodeURIComponent(teamId)}/vault/team-key`
const state = (teamId: string) => call<State>('GET', base(teamId))
const send = <T>(method: string, teamId: string, path: string, body?: unknown) =>
  call<T>(method, `${base(teamId)}${path}`, body, { retry: false })
const b64 = (bytes: Buffer) => bytes.toString('base64')

/** Every version's key, by number, opened with this device's key once its recipient is approved. */
export async function teamKeys(teamId: string, found?: State): Promise<Map<number, Buffer>> {
  const mine = await enrolledKey()
  const current = found ?? (await state(teamId))
  const own = current.recipients.find((r) => r.deviceId === mine.deviceId && r.state === 'approved')

  if (!own) throw fail('This device does not hold the team key yet.')

  return new Map(
    current.versions.map((v) => {
      const wrapped = v.wraps.find((w) => w.recipientId === own.id)

      if (!wrapped) throw fail('This device does not hold every version of the team key.')

      return [v.version, unwrapTeamKey(wrapped.wrapped, teamId, v.version, mine.privateKey)]
    }),
  )
}

const wrapEvery = (keys: Map<number, Buffer>, teamId: string, to: Buffer) =>
  [...keys].map(([version, key]) => ({ version, wrapped: wrapTeamKey(key, teamId, version, to) }))

function kindOf(r: Recipient): TeamKeyRecipient['kind'] {
  if (r.deviceId === RECOVERY) return 'recovery'

  return r.computer ? 'computer' : 'device'
}

export async function teamStatus(teamId: string): Promise<TeamKeyStatus> {
  const found = await state(teamId)
  const device = await loadDevice()
  const mine = found.recipients.find((r) => r.deviceId === device?.deviceId)
  // Holding it means opening every version, not what the backend says about this device.
  const holds =
    mine?.state === 'approved' &&
    found.versions.length > 0 &&
    (await teamKeys(teamId, found).then(
      () => true,
      () => false,
    ))

  return {
    thisRecipientId: mine?.id ?? null,
    holds,
    version: found.versions.at(-1)?.version ?? null,
    rotationRequired: found.rotationRequired,
    backup: found.backup,
    recipients: found.recipients.map((r) => ({
      id: r.id,
      userId: r.userId,
      name: r.name,
      kind: kindOf(r),
      state: r.state,
      // As in `status`, this device's print comes from the key it holds.
      fingerprint: fingerprint(
        r.id === mine?.id && device
          ? publicKeyFromPrivate(Buffer.from(device.privateKey, 'base64'))
          : Buffer.from(r.publicKey, 'base64'),
      ),
    })),
  }
}

/** Asks for the team key for this device, or for `deviceId`: a computer's Vault device this person manages. */
export async function teamJoin(teamId: string, deviceId?: string): Promise<void> {
  await send('POST', teamId, '/recipients', {
    deviceId: deviceId ?? (await enrolledKey()).deviceId,
  })
}

/** A pending recipient, only with the key whose fingerprint the person compared. */
function pending(found: State, recipientId: string, confirmed: string) {
  const target = found.recipients.find((r) => r.id === recipientId)

  if (target?.state !== 'pending') throw fail('That device is no longer waiting for the team key.')
  if (!found.versions.length) throw fail('Create the team key first.')
  const publicKey = Buffer.from(target.publicKey, 'base64')

  if (fingerprint(publicKey) !== confirmed)
    throw fail('That device’s key changed since you compared it. Nothing was approved.')

  return { target, publicKey }
}

/** An administrator gives a pending device every version of the team key. */
export async function teamApprove(teamId: string, recipientId: string, confirmed: string) {
  const found = await state(teamId)
  const { publicKey } = pending(found, recipientId, confirmed)
  const wraps = wrapEvery(await teamKeys(teamId, found), teamId, publicKey)

  await send('POST', teamId, `/recipients/${encodeURIComponent(recipientId)}/approve`, { wraps })
}

/** The code's keys and the recovery key the team has, which they must match. */
async function recoveryFor(teamId: string, code: string) {
  let keys: ReturnType<typeof recoveryKeys>

  try {
    keys = recoveryKeys(code, teamId)
  } catch {
    throw fail('That is not a recovery code.')
  }
  const { recovery } = await call<{ recovery: Recovery | null }>('GET', `${base(teamId)}/recovery`)

  if (recovery?.publicKey !== b64(keys.publicKey))
    throw fail('That is not the team’s recovery code.')

  return { keys, recovery }
}

/** With no device left holding it, an administrator approves their own new device with the recovery code. */
export async function teamApproveWithCode(
  teamId: string,
  recipientId: string,
  confirmed: string,
  code: string,
) {
  const found = await state(teamId)
  const { target, publicKey } = pending(found, recipientId, confirmed)
  const { keys, recovery } = await recoveryFor(teamId, code)
  const opened = new Map(
    recovery.wraps.map((w) => [
      w.version,
      unwrapTeamKey(w.wrapped, teamId, w.version, keys.privateKey),
    ]),
  )

  await send('POST', teamId, `/recipients/${encodeURIComponent(recipientId)}/approve`, {
    wraps: wrapEvery(opened, teamId, publicKey),
    recoverySignature: b64(keys.sign('approve', teamId, recipientId, target.publicKey)),
  })
}

/**
 * Makes the next version, for exactly the approved recipients. The first, an administrator's,
 * is wrapped for their own devices and approves them: this one asks first if it has not.
 */
export async function teamRotate(teamId: string): Promise<void> {
  const { userId } = await signedIn()

  if (!userId) throw fail('Sign in again to use the vault.')
  let found = await state(teamId)

  if (!found.versions.length) {
    const mine = await enrolledKey()

    if (!found.recipients.some((r) => r.deviceId === mine.deviceId)) {
      await teamJoin(teamId, mine.deviceId)
      found = await state(teamId)
    }
  }
  const { version, wraps } = nextVersion(teamId, userId, found)

  await send('POST', teamId, '/versions', { version, wraps })
}

export async function teamRemove(teamId: string, recipientId: string): Promise<void> {
  await send('DELETE', teamId, `/recipients/${encodeURIComponent(recipientId)}`)
}

/** A new recovery code, every version wrapped for it, returned once to show: the old one stops counting. */
export async function teamSetRecovery(teamId: string): Promise<string> {
  const opened = await teamKeys(teamId)

  if (!opened.size) throw fail('Create the team key first.')
  const code = newRecoveryCode()
  const keys = recoveryKeys(code, teamId)

  await send('PUT', teamId, '/recovery', {
    publicKey: b64(keys.publicKey),
    signingKey: b64(keys.signingKey),
    wraps: wrapEvery(opened, teamId, keys.publicKey),
  })

  return code
}

/** The code typed back, so the team counts as backed up only once it was written down. */
export async function teamVerifyRecovery(teamId: string, code: string): Promise<TeamKeyBackup> {
  const { keys, recovery } = await recoveryFor(teamId, code)
  const signature = b64(keys.sign('verify', teamId, recovery.id))

  return (await send<{ backup: TeamKeyBackup }>('POST', teamId, '/recovery/verify', { signature }))
    .backup
}
