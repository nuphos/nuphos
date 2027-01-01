// The team key of an end-to-end encrypted team (nuphos/nuphos#7145): each version's key is wrapped
// per recipient with the Vault item-key wrap, bound to the team and version instead of an item
// name, and a recovery code gives one more recipient and the key that signs for it.

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'

import { publicKeyFromPrivate, unwrap, wrap } from './crypto.ts'

// Not a valid Vault item name (no `/` or `|`), so a team key and an item key never open as each other.
const bound = (teamId: string, version: number) => `nuphos-team-key/v1|${teamId}|${String(version)}`

export const wrapTeamKey = (key: Buffer, teamId: string, version: number, to: Buffer) =>
  wrap(key, bound(teamId, version), to)

export const unwrapTeamKey = (wrapped: string, teamId: string, version: number, own: Buffer) =>
  unwrap(wrapped, bound(teamId, version), own)

// --- Codes a person reads and types, in Crockford base32 ---

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_BYTES = 20
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex')
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

/** `bytes` in groups of four, for reading aloud or writing down. */
export function codeOf(bytes: Buffer): string {
  let bits = ''

  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')

  return (bits.match(/.{5}/g) ?? [])
    .map((five) => ALPHABET[parseInt(five, 2)])
    .join('')
    .replace(/.{4}(?!$)/g, '$&-')
}

/** The `size` bytes of a typed code, forgiving case, spaces, dashes and the usual look-alikes. */
export function codeBytes(code: string, size: number): Buffer {
  const clean = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')

  if (!/^[0-9A-HJKMNP-TV-Z]*$/.test(clean) || clean.length !== (size * 8) / 5)
    throw new Error('not a code')
  let bits = ''

  for (const c of clean) bits += ALPHABET.indexOf(c).toString(2).padStart(5, '0')

  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)))
}

/** The bytes of a device's code that only the device knows. */
export const SECRET_BYTES = 5
const PRINT_BYTES = 10
const printOf = (publicKey: Buffer) =>
  createHash('sha256').update(publicKey).digest().subarray(0, PRINT_BYTES)

/** What a waiting device shows: its key's fingerprint, then its secret. */
export const deviceCode = (publicKey: Buffer, secret: Buffer) =>
  codeOf(Buffer.concat([printOf(publicKey), secret]))

/** The secret in a typed device code, or null when it is the code of another key. */
export function secretIn(code: string, publicKey: Buffer): Buffer | null {
  const bytes = codeBytes(code, PRINT_BYTES + SECRET_BYTES)

  return printOf(publicKey).equals(bytes.subarray(0, PRINT_BYTES))
    ? bytes.subarray(PRINT_BYTES)
    : null
}

/** A new recovery code: 160 random bits. */
export const newRecoveryCode = () => codeOf(randomBytes(CODE_BYTES))

const derive = (code: string, teamId: string, what: string) =>
  Buffer.from(
    hkdfSync(
      'sha256',
      codeBytes(code, CODE_BYTES),
      teamId,
      `nuphos-team-key/v1 recovery ${what}`,
      32,
    ),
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
    /** What `secretIn` is for a device: the approval of the code itself answers it. */
    secret: derive(code, teamId, 'confirm'),
    /** Proof of the code: `verify, teamId, recoveryId` or `approve, teamId, recipientId, devicePublicKey`. */
    sign: (...parts: string[]) =>
      sign(null, Buffer.from(['nuphos-e2e/v1 recovery', ...parts].join('|')), signer),
  }
}
