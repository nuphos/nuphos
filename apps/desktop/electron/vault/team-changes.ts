// Changes to the team key (nuphos/nuphos#7145): who gets it, its versions, and the recovery code.
// Each one carries what the other devices check (nuphos/nuphos#7143).

import { randomBytes } from 'node:crypto'

import { call } from '../atlas/client.ts'

import { fail, loadDevice } from './device-record.ts'
import { newRecoveryCode, recoveryKeys, secretIn, unwrapTeamKey, wrapTeamKey } from './team-key.ts'
import { ownSecret, remember } from './team-memory.ts'
import { acceptedOf, confirmOf, confirms, holderOf, linkOf } from './team-proof.ts'
import {
  RECOVERY,
  base,
  holdsNewest,
  keyOf,
  ownDevice,
  send,
  state,
  teamJoin,
  teamKeys,
  unwrapOwn,
} from './team.ts'

import type { TeamKeyBackup } from '../../src/types/vault'
import type { Confirm, TeamKeys } from './team-proof.ts'
import type { Own, Recipient } from './team.ts'

type Recovery = {
  id: string
  publicKey: string
  wraps: { version: number; wrapped: string }[]
  confirm?: Confirm
}

const b64 = (bytes: Buffer) => bytes.toString('base64')

const wrapEvery = (keys: TeamKeys, teamId: string, to: Buffer) =>
  [...keys].map(([version, key]) => ({ version, wrapped: wrapTeamKey(key, teamId, version, to) }))

const approve = (teamId: string, recipientId: string, body: object) =>
  send('POST', teamId, `/recipients/${encodeURIComponent(recipientId)}/approve`, body)

/** What lets a recipient check its copies, and every holder that it got them. */
const proofsFor = (keys: TeamKeys, teamId: string, publicKey: Buffer, secret: Buffer) => ({
  holder: holderOf(keys, teamId, publicKey),
  confirm: confirmOf(keys, teamId, publicKey, secret),
})

/** An administrator gives a pending device every version of the team key, with the code it shows. */
export async function teamApprove(teamId: string, recipientId: string, code: string) {
  const found = await state(teamId)
  const target = found.recipients.find((r) => r.id === recipientId)

  if (target?.state !== 'pending') throw fail('That device is no longer waiting for the team key.')
  const publicKey = keyOf(target)
  let secret: Buffer | null

  try {
    secret = secretIn(code, publicKey)
  } catch {
    throw fail('That is not a device’s code. It has 24 letters and digits.')
  }
  if (!secret) throw fail('That is the code of another device. Nothing was approved.')
  const keys = await teamKeys(teamId, found)

  await approve(teamId, recipientId, {
    wraps: wrapEvery(keys, teamId, publicKey),
    proofs: proofsFor(keys, teamId, publicKey, secret),
  })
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

/** With no device left holding it, an administrator lets this waiting device in with the recovery code. */
export async function teamApproveWithCode(teamId: string, code: string) {
  const mine = await ownDevice()
  const found = await state(teamId)
  const target = found.recipients.find((r) => r.deviceId === mine.deviceId)

  if (target?.state !== 'pending') throw fail('This device is not waiting for the team key.')
  const { keys, recovery } = await recoveryFor(teamId, code)
  const opened = new Map(
    recovery.wraps.map((w) => [
      w.version,
      unwrapTeamKey(w.wrapped, teamId, w.version, keys.privateKey),
    ]),
  )

  if (
    found.link &&
    !(recovery.confirm && confirms(opened, teamId, found.link, keys, recovery.confirm))
  )
    throw fail('The team key does not match this recovery code. Nothing was approved.')

  await approve(teamId, target.id, {
    wraps: wrapEvery(opened, teamId, mine.publicKey),
    recoverySignature: b64(keys.sign('approve', teamId, target.id, target.publicKey)),
    ...(found.link && {
      proofs: proofsFor(opened, teamId, mine.publicKey, await ownSecret(mine.deviceId, teamId)),
    }),
  })
}

/** This device's recipient, which it asks for when it has not. */
async function joined(teamId: string, mine: Own) {
  const find = async () =>
    (await state(teamId)).recipients.find((r) => r.deviceId === mine.deviceId)
  const own = await find()

  if (own) return own
  await teamJoin(teamId, mine.deviceId)

  return find()
}

/**
 * Makes the next version, for this device and everyone the newest version vouches for. The rest
 * ask again, and so does who `leaves`, whatever the backend lists. The first version, and the one
 * after a version without a link, is for this device alone.
 */
export async function teamRotate(
  teamId: string,
  leaves?: (r: Recipient) => boolean,
): Promise<void> {
  const mine = await ownDevice()
  const found = await state(teamId)
  const known = mine.teams?.[teamId]?.accepted

  if (!found.link && known)
    throw fail('This device remembers a newer team key than the one it was given.')
  const first = !found.versions.length
  const old = first
    ? new Map<number, Buffer>()
    : found.link
      ? await teamKeys(teamId, found)
      : unwrapOwn(teamId, found, mine).keys
  const own = first
    ? await joined(teamId, mine)
    : found.recipients.find((r) => r.deviceId === mine.deviceId)

  if (!own) throw fail('This device does not hold the team key yet.')
  const others = first
    ? []
    : found.recipients.filter((r) => r.state === 'approved' && r.id !== own.id)
  const keeps = (r: Recipient) => Boolean(found.link) && !leaves?.(r) && holdsNewest(old, teamId, r)
  const version = old.size + 1
  const key = randomBytes(32)
  const keys = new Map(old).set(version, key)
  const made = acceptedOf(keys)
  const wrapNewest = (recipientId: string, publicKey: Buffer) => ({
    recipientId,
    wrapped: wrapTeamKey(key, teamId, version, publicKey),
    holder: holderOf(keys, teamId, publicKey),
  })

  // Kept first: an answer lost on the way back must not leave this device unsure of its own key.
  await remember(mine.deviceId, teamId, (now) => ({ ...now, made }))
  await send('POST', teamId, '/versions', {
    version,
    link: linkOf(keys, teamId),
    wraps: [
      wrapNewest(own.id, mine.publicKey),
      ...others.filter(keeps).map((r) => wrapNewest(r.id, keyOf(r))),
    ],
    waiting: others.filter((r) => !keeps(r)).map((r) => r.id),
  })
  await remember(mine.deviceId, teamId, () => ({ accepted: made }))
}

const holds = (teamId: string) =>
  teamKeys(teamId).then(
    () => true,
    () => false,
  )
const hasKey = (publicKey: Buffer) => (r: Recipient) => keyOf(r).equals(publicKey)

/** Drops a recipient. On a device that holds the key, a new version leaves it out at once. */
export async function teamRemove(teamId: string, recipientId: string): Promise<void> {
  const found = await state(teamId)
  const target = found.recipients.find((r) => r.id === recipientId)
  const mine = await loadDevice()
  const rotates =
    target?.state === 'approved' && target.deviceId !== mine?.deviceId && (await holds(teamId))

  await send('DELETE', teamId, `/recipients/${encodeURIComponent(recipientId)}`)
  if (rotates) await teamRotate(teamId, hasKey(keyOf(target)))
}

/** Someone was removed from the team: where this device holds the key, a new version leaves them out. */
export async function teamMemberRemoved(teamId: string, userId: string): Promise<void> {
  if (await holds(teamId)) await teamRotate(teamId, (r) => r.userId === userId)
}

/** A new recovery code, every version wrapped for it, returned once to show: the old one stops counting. */
export async function teamSetRecovery(teamId: string): Promise<string> {
  const found = await state(teamId)

  if (!found.versions.length) throw fail('Create the team key first.')
  const opened = await teamKeys(teamId, found)
  const replaced = found.recipients.find((r) => r.deviceId === RECOVERY)
  const code = newRecoveryCode()
  const keys = recoveryKeys(code, teamId)

  await send('PUT', teamId, '/recovery', {
    publicKey: b64(keys.publicKey),
    signingKey: b64(keys.signingKey),
    wraps: wrapEvery(opened, teamId, keys.publicKey),
    proofs: proofsFor(opened, teamId, keys.publicKey, keys.secret),
  })
  // The new code is shown whatever happens here: `rotationRequired` still asks for the version.
  if (replaced) await teamRotate(teamId, hasKey(keyOf(replaced))).catch(() => {})

  return code
}

/** The code typed back, so the team counts as backed up only once it was written down. */
export async function teamVerifyRecovery(teamId: string, code: string): Promise<TeamKeyBackup> {
  const { keys, recovery } = await recoveryFor(teamId, code)
  const signature = b64(keys.sign('verify', teamId, recovery.id))

  return (await send<{ backup: TeamKeyBackup }>('POST', teamId, '/recovery/verify', { signature }))
    .backup
}
