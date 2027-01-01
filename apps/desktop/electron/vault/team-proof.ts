// What the team key itself vouches for (nuphos/nuphos#7143): which versions belong together, which
// devices hold the newest one, and that an approval came from a device that holds it. Each value is
// an HMAC under a key derived from the newest version, so only a holder can make or check one.

import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'

/** Every version's key, by number. */
export type TeamKeys = ReadonlyMap<number, Buffer>
/** The newest version a device accepted, and the hash of its key. */
export type Accepted = { version: number; hash: string }
/** The answer to a device's code, under the version it was approved at. */
export type Confirm = { version: number; proof: string }

const number = (n: number) => {
  const bytes = Buffer.alloc(4)

  bytes.writeUInt32BE(n)

  return bytes
}

function mac(key: Buffer, teamId: string, label: string, ...data: Buffer[]) {
  const derived = Buffer.from(hkdfSync('sha256', key, teamId, `nuphos-team-key/v1 ${label}`, 32))

  return createHmac('sha256', derived).update(Buffer.concat(data)).digest('base64')
}

function newest(keys: TeamKeys) {
  const version = keys.size
  const all = Array.from({ length: version }, (_, n) => keys.get(n + 1))
  const key = all.at(-1)

  if (!key || all.some((k) => k?.length !== 32)) throw new Error('not every version is here')

  return { version, key, before: all.slice(0, -1) as Buffer[] }
}

/** Ties every earlier version to the newest. */
export function linkOf(keys: TeamKeys, teamId: string) {
  const { version, key, before } = newest(keys)

  return mac(key, teamId, 'link', number(version), ...before)
}

/** Says the device with `publicKey` holds the newest version. */
export function holderOf(keys: TeamKeys, teamId: string, publicKey: Buffer) {
  const { version, key } = newest(keys)

  return mac(key, teamId, 'holder', number(version), publicKey)
}

/** Answers a new device's code: `secret` is the part of it that only the device showed. */
export function confirmOf(keys: TeamKeys, teamId: string, publicKey: Buffer, secret: Buffer) {
  const { version, key } = newest(keys)

  return mac(key, teamId, 'confirm', number(version), publicKey, secret)
}

export const sameProof = (expected: string, given: string | undefined) => {
  const [a, b] = [Buffer.from(expected), Buffer.from(given ?? '')]

  return a.length === b.length && timingSafeEqual(a, b)
}

/** Whether `confirm`, made at its version, answers the code this device showed with `secret`. */
export function confirms(
  keys: TeamKeys,
  teamId: string,
  link: string,
  device: { publicKey: Buffer; secret: Buffer },
  confirm: Confirm,
) {
  if (!keys.has(confirm.version)) return false
  const then = new Map([...keys].filter(([version]) => version <= confirm.version))

  return (
    sameProof(confirmOf(then, teamId, device.publicKey, device.secret), confirm.proof) &&
    sameProof(linkOf(keys, teamId), link)
  )
}

const hashOf = (key: Buffer) => createHash('sha256').update(key).digest('base64')

/** What a device keeps once it accepted `keys`. */
export function acceptedOf(keys: TeamKeys): Accepted {
  const { version, key } = newest(keys)

  return { version, hash: hashOf(key) }
}

/** Whether `keys` continue from what this device accepted before, and belong together. */
export function continues(keys: TeamKeys, teamId: string, link: string, was: Accepted) {
  const known = keys.get(was.version)

  return known !== undefined && hashOf(known) === was.hash && sameProof(linkOf(keys, teamId), link)
}
