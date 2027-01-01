// The envelope of an end-to-end encrypted team field (nuphos/nuphos#7146), byte for byte the
// CLI's (`apps/cli/src/envelope.rs`): `e2e1.<keyVersion>.<base64url(salt ‖ nonce ‖ ct ‖ tag)>`,
// sealed with AES-256-GCM under a key derived per value from the team key with HKDF-SHA256.

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'

const KINDS = ['message', 'event', 'memory', 'title'] as const

export type Kind = (typeof KINDS)[number]
/** Where a value lives, bound as associated data so it opens nowhere else. */
export type Place = { teamId: string; kind: Kind; recordId: string; field: string }

export const UNREADABLE = 'Can’t decrypt this message on this device.'

const PREFIX = /^e2e(\d+)\./
const SALT = 16
const NONCE = 12
const TAG = 16
/** The team key's own bound on versions (`MAX_TEAM_KEY_VERSIONS` in the backend). */
const MAX_VERSION = 1000

/** Encryption adds this many bytes before base64. */
export const OVERHEAD = SALT + NONCE + TAG

function associated({ teamId, kind, recordId, field }: Place): Buffer {
  const parts = [teamId, kind, recordId, field]

  if (!KINDS.includes(kind) || parts.some((p) => !p || p.includes('|')))
    throw new Error('invalid place')

  return Buffer.from(['nuphos-e2e/v1', ...parts].join('|'))
}

const recordKey = (teamKey: Buffer, salt: Buffer, kind: Kind) =>
  Buffer.from(hkdfSync('sha256', teamKey, salt, `nuphos-e2e/v1 ${kind}`, 32))

/** Whether a stored value is an envelope; anything else is legacy plaintext. */
export const isEnvelope = (value: string) => PREFIX.test(value)

/**
 * A run of envelopes back to back, as a computer streams a reply (the backend's `ENVELOPES`),
 * anywhere in a string: a steer with files comes back as its envelope and then their names.
 * Each body stops where the next `e2e1.` begins and is at least OVERHEAD bytes long. A chat's
 * post in an agent's page follows the chat it is sealed for (the backend's `sealedFor`).
 * In JSON text a line break before one is `\n`, whose letter is no part of a word.
 * `{59}` then `*`, since `{59,}` overflows V8's stack on a long message.
 */
export const SEALED =
  // eslint-disable-next-line sonarjs/regex-complexity -- the simpler forms miss a long payload or end it in the wrong place
  /(?:sealed-for:([\w-]+):|(?<!(?<!\\)[\w-]))((?:e2e1\.[1-9]\d{0,3}\.[\w-]{59}[\w-]*)+)(?<!e2e1(?=\.))(?!(?!e2e1\.)[\w-])/g

/**
 * The place every title and Bot's name is sealed for (nuphos/nuphos#7148), instead of its own
 * conversation, so one opens wherever the backend quotes it: a list, a card, a prompt.
 */
export const NAME = 'name'
const NAMED = `sealed-for:${NAME}:`

export const holdsName = (text: string) => text.includes(`${NAMED}e2e1.`)

export const sealName = (teamKey: Buffer, version: number, teamId: string, name: string) =>
  NAMED +
  sealField(teamKey, version, { teamId, kind: 'message', recordId: NAME, field: 'text' }, name)

/** The envelopes of a SEALED run. */
export const envelopes = (run: string) => run.split(/(?=e2e1\.)/)

/** The team key's versions in `held`, each by its number. */
export const keyIn = (held?: Map<number, Buffer>) => (version: number) => {
  const key = held?.get(version)

  if (!key) throw new Error('This computer does not hold that version of the team key.')

  return key
}

/** The newest key version the envelopes in `text` name, for a computer that holds older ones. */
export const newestVersion = (text: string) => {
  const versions = [...text.matchAll(/e2e1\.([1-9]\d{0,3})\./g)].map((match) => Number(match[1]))

  return versions.length ? Math.max(...versions) : undefined
}

/**
 * `text` with every run of envelopes as `open` gives it. A chat's post is written as the backend
 * writes a plaintext one there: fenced, in a JSON string, so its words cannot leave either. A
 * `text` that is one such run, as a title or a typed answer's record is, is in neither, nor is
 * one that is not `quoted`. `open` also learns whether the run is all of a quoted string, as one
 * in JSON is.
 */
export const openRuns = (
  text: string,
  open: (run: string, chatId?: string, inString?: boolean) => string,
  quoted = true,
) =>
  text.replace(SEALED, (whole, chatId: string | undefined, run: string, start: number) =>
    chatId && quoted && whole !== text
      ? JSON.stringify(open(run, chatId).replaceAll('<', '&lt;')).slice(1, -1)
      : open(run, chatId, text[start - 1] === '"' && text[start + whole.length] === '"'),
  )

/** A chat's post opened for an agent. One that cannot open says so, and the rest still reads. */
export function openPost(keys: Map<number, Buffer>, teamId: string, chatId: string, run: string) {
  const at: Place = { teamId, kind: 'message', recordId: chatId, field: 'text' }

  try {
    return envelopes(run)
      .map((one) => openField(keyIn(keys), at, one))
      .join('')
  } catch {
    return UNREADABLE
  }
}

/** One retry's salt and nonce: any other text, place or key gets others, as if they were random. */
function repeated(teamKey: Buffer, at: Place, plain: string, retry: string): Buffer {
  const key = Buffer.from(hkdfSync('sha256', teamKey, '', 'nuphos-e2e/v1 retry', 32))

  return createHmac('sha256', key)
    .update(JSON.stringify([associated(at).toString('utf-8'), retry, plain]))
    .digest()
}

/**
 * A call the server knows again by its key names it as `retry`: the same text is sealed the same
 * then, so the server can tell a retry from another text under that key.
 */
export function sealField(
  teamKey: Buffer,
  version: number,
  at: Place,
  plain: string,
  retry?: string,
): string {
  if (!Number.isInteger(version) || version < 1 || version > MAX_VERSION)
    throw new Error('invalid key version')
  const drawn =
    retry === undefined ? randomBytes(SALT + NONCE) : repeated(teamKey, at, plain, retry)
  const salt = drawn.subarray(0, SALT)
  const nonce = drawn.subarray(SALT, SALT + NONCE)
  const cipher = createCipheriv('aes-256-gcm', recordKey(teamKey, salt, at.kind), nonce)

  cipher.setAAD(associated(at))
  const body = Buffer.concat([
    salt,
    nonce,
    cipher.update(plain, 'utf-8'),
    cipher.final(),
    cipher.getAuthTag(),
  ])

  return `e2e1.${String(version)}.${body.toString('base64url')}`
}

/** The team key version a value was sealed under, to find the key before opening it. */
export function keyVersion(value: string): number {
  const match = /^e2e1\.([1-9]\d{0,3})\.[A-Za-z0-9_-]+$/.exec(value)
  const version = Number(match?.[1])

  if (!match || version > MAX_VERSION) throw new Error('not an envelope this version reads')

  return version
}

/** Opens a value with the team key of its version; a legacy value comes back as it is. */
export function openField(teamKey: (version: number) => Buffer, at: Place, value: string): string {
  if (!isEnvelope(value)) return value
  const version = keyVersion(value)
  const encoded = value.slice(value.lastIndexOf('.') + 1)
  const body = Buffer.from(encoded, 'base64url')

  // Node ignores stray trailing bits; refuse them as the CLI does, so both read the same values.
  if (body.toString('base64url') !== encoded) throw new Error('envelope not canonical')
  if (body.length < OVERHEAD) throw new Error('envelope too short')
  const salt = body.subarray(0, SALT)
  const decipher = createDecipheriv(
    'aes-256-gcm',
    recordKey(teamKey(version), salt, at.kind),
    body.subarray(SALT, SALT + NONCE),
  )

  decipher.setAAD(associated(at))
  decipher.setAuthTag(body.subarray(body.length - TAG))

  return Buffer.concat([
    decipher.update(body.subarray(SALT + NONCE, body.length - TAG)),
    decipher.final(),
  ]).toString('utf-8')
}
