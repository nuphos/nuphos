// Turns what a page asked for into what the native module may run. With Apple's browser
// entitlement macOS signs for any relying party we name, so this check is what keeps one
// site from asking for another's passkey.
import { getDomain } from 'tldts'

export type NativePasskeyRequest = {
  type: 'get' | 'create'
  origin: string
  rpId: string
  challenge: string
  credentialIds: string[]
  userVerification: 'required' | 'preferred' | 'discouraged'
  attachment?: 'platform' | 'cross-platform'
  residentKey: 'required' | 'preferred' | 'discouraged'
  attestation: 'none' | 'indirect' | 'direct' | 'enterprise'
  user?: { id: string; name: string; displayName: string }
  algorithms: number[]
}

export class PasskeyRefusal extends Error {
  constructor(name: 'SecurityError' | 'NotAllowedError' | 'TypeError', message: string) {
    super(message)
    this.name = name
  }
}

function originHost(origin: string): string {
  const url = URL.parse(origin)

  if (
    url &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost'))
  )
    return url.hostname
  throw new PasskeyRefusal('SecurityError', 'Passkeys need a secure origin.')
}

function relyingParty(host: string, asked: unknown): string {
  const rpId = asked === undefined ? host : asked
  const isAddress = /^[\d.]+$/.test(host) || host.startsWith('[')

  // A parent domain must be someone's own domain, never a public suffix such as `github.io`.
  if (
    !isAddress &&
    typeof rpId === 'string' &&
    (rpId === host ||
      (host.endsWith(`.${rpId}`) && getDomain(rpId, { allowPrivateDomains: true }) !== null))
  )
    return rpId
  throw new PasskeyRefusal('SecurityError', 'The relying party ID does not match this page.')
}

const BASE64URL = /^[\w-]+$/
const malformed = () => new PasskeyRefusal('TypeError', 'Malformed passkey request.')

// The native decoder must get something it can decode; a length of 4n+1 is not base64.
function bytes(value: unknown, maxBytes: number): string {
  if (
    typeof value === 'string' &&
    value.length <= Math.ceil((maxBytes * 4) / 3) &&
    value.length % 4 !== 1 &&
    BASE64URL.test(value)
  )
    return value
  throw malformed()
}

// A lone surrogate has no UTF-8 form, so the native JSON parser would reject the request.
function text(value: unknown): string {
  if (typeof value === 'string' && value.length <= 1024 && !/\p{Surrogate}/u.test(value))
    return value
  throw malformed()
}

function list(value: unknown): unknown[] {
  if (value === undefined) return []
  if (Array.isArray(value) && value.length <= 256) return value
  throw malformed()
}

function oneOf<const T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.find((each) => each === value) ?? fallback
}

const PREFERENCES = ['required', 'preferred', 'discouraged'] as const

export function checkPasskeyRequest(origin: string, raw: unknown): NativePasskeyRequest {
  const host = originHost(origin)
  const input = (typeof raw === 'object' && raw ? raw : {}) as Record<string, unknown>
  const type = oneOf(input.type, ['get', 'create'], 'get')
  const user = input.user as Record<string, unknown> | undefined

  if (type === 'create' && !user?.name) throw malformed()

  return {
    type,
    origin,
    rpId: relyingParty(host, input.rpId),
    challenge: bytes(input.challenge, 4096),
    // 1023 and 64 bytes are WebAuthn's own limits for a credential and a user ID.
    credentialIds: list(input.credentialIds).map((each) => bytes(each, 1023)),
    userVerification: oneOf(input.userVerification, PREFERENCES, 'preferred'),
    attachment:
      input.attachment === 'platform' || input.attachment === 'cross-platform'
        ? input.attachment
        : undefined,
    residentKey: oneOf(input.residentKey, PREFERENCES, 'discouraged'),
    attestation: oneOf(input.attestation, ['none', 'indirect', 'direct', 'enterprise'], 'none'),
    user:
      type === 'create' && user
        ? {
            id: bytes(user.id, 64),
            name: text(user.name),
            displayName: text(user.displayName ?? ''),
          }
        : undefined,
    algorithms: list(input.algorithms).filter((each): each is number => Number.isSafeInteger(each)),
  }
}
