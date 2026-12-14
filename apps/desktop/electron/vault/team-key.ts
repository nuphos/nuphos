// The team key of an end-to-end encrypted team (nuphos/nuphos#7145): each version's key is wrapped
// per recipient with the Vault item-key wrap, bound to the team and version instead of an item
// name, and a recovery code gives one more recipient and the key that signs for it.

import { createPrivateKey, createPublicKey, hkdfSync, randomBytes, sign } from 'node:crypto'

import { publicKeyFromPrivate, unwrap, wrap } from './crypto.ts'

/** What `GET /vault/team-key` returns, as far as wrapping and rotating need it. */
export type TeamKeyState = {
  recipients: { id: string; userId: string; publicKey: string; state: 'pending' | 'approved' }[]
  versions: { version: number; wraps: { recipientId: string; wrapped: string }[] }[]
  rotationRequired: boolean
}

// Not a valid Vault item name (no `/` or `|`), so a team key and an item key never open as each other.
const bound = (teamId: string, version: number) => `nuphos-team-key/v1|${teamId}|${String(version)}`

export const wrapTeamKey = (key: Buffer, teamId: string, version: number, to: Buffer) =>
  wrap(key, bound(teamId, version), to)

export const unwrapTeamKey = (wrapped: string, teamId: string, version: number, own: Buffer) =>
  unwrap(wrapped, bound(teamId, version), own)

/**
 * The next version: a new key wrapped for exactly the approved recipients, the recovery key among
 * them. The first is wrapped for the creating administrator's own recipients, which it approves.
 */
export function nextVersion(teamId: string, userId: string, state: TeamKeyState) {
  const version = (state.versions.at(-1)?.version ?? 0) + 1
  const key = randomBytes(32)
  const wraps = state.recipients
    .filter((r) => (version === 1 ? r.userId === userId : r.state === 'approved'))
    .map((r) => ({
      recipientId: r.id,
      wrapped: wrapTeamKey(key, teamId, version, Buffer.from(r.publicKey, 'base64')),
    }))

  return { version, key, wraps }
}

// --- The recovery code: 160 random bits as 32 Crockford base32 characters ---

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_BYTES = 20
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex')
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

/** A new recovery code, in groups of four for reading aloud or writing down. */
export function newRecoveryCode(bytes = randomBytes(CODE_BYTES)): string {
  let bits = ''

  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')

  return (bits.match(/.{5}/g) ?? [])
    .map((five) => ALPHABET[parseInt(five, 2)])
    .join('')
    .replace(/.{4}(?!$)/g, '$&-')
}

/** The code's bytes, forgiving case, spaces, dashes and the usual look-alikes. */
export function recoveryCodeBytes(code: string): Buffer {
  const clean = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')

  if (!/^[0-9A-HJKMNP-TV-Z]{32}$/.test(clean)) throw new Error('not a recovery code')
  let bits = ''

  for (const c of clean) bits += ALPHABET.indexOf(c).toString(2).padStart(5, '0')

  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)))
}

const derive = (code: string, teamId: string, what: string) =>
  Buffer.from(
    hkdfSync('sha256', recoveryCodeBytes(code), teamId, `nuphos-team-key/v1 recovery ${what}`, 32),
  )

/** The recovery recipient's keys and the signer the backend checks, all from the code and the team. */
export function recoveryKeys(code: string, teamId: string) {
  const privateKey = derive(code, teamId, 'x25519')
  const signer = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8, derive(code, teamId, 'ed25519')]),
    format: 'der',
    type: 'pkcs8',
  })
  const signingKey = createPublicKey(signer)
    .export({ format: 'der', type: 'spki' })
    .subarray(ED25519_SPKI.length)

  return {
    privateKey,
    publicKey: publicKeyFromPrivate(privateKey),
    signingKey,
    /** Proof of the code: `verify, teamId, recoveryId` or `approve, teamId, recipientId, devicePublicKey`. */
    sign: (...parts: string[]) =>
      sign(null, Buffer.from(['nuphos-e2e/v1 recovery', ...parts].join('|')), signer),
  }
}
