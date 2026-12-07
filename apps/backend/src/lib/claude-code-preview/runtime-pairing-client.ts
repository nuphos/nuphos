import { AppError } from '@/lib/errors'

import { isAllowedRemoteOpenAbUrl } from './runtime-backend-url'
import { storedAuthKey } from './runtime-registry-credentials'

import type { EncryptedEnvelope } from '@/models'

const PAIRING_TIMEOUT_MS = 10_000
const MAX_RESPONSE_BYTES = 16 * 1024

export type RuntimePairing = {
  bindingId: string
  runtimeInstanceId: string
  pairedAt: Date
  pairedByUserId: string
}

export type BindingStatus = 'active' | 'pending' | 'revoked' | 'unknown'

type Fetch = typeof fetch

export function pairingHttpBase(acpUrl: string): string | null {
  if (!isAllowedRemoteOpenAbUrl(acpUrl)) return null
  try {
    const url = new URL(acpUrl)

    return `${url.protocol === 'wss:' ? 'https:' : 'http:'}//${url.host}`
  } catch {
    return null
  }
}

async function readCapped(response: Response): Promise<unknown> {
  const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined

  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0

  for (;;) {
    const { done, value } = await reader.read()

    if (done) break
    size += value.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new Error('runtime response too large')
    }
    chunks.push(value)
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks))

  return text ? (JSON.parse(text) as unknown) : null
}

async function request(
  fetchImpl: Fetch,
  acpUrl: string,
  path: string,
  init: { method: 'GET' | 'POST'; bearer?: string; body?: unknown },
): Promise<{ status: number; body: unknown }> {
  const base = pairingHttpBase(acpUrl)

  if (!base)
    throw new AppError(
      422,
      'invalid_runtime_url',
      'Agent URL must be wss://, or ws:// on a *.svc cluster-internal host.',
    )
  const response = await fetchImpl(`${base}${path}`, {
    method: init.method,
    redirect: 'manual',
    signal: AbortSignal.timeout(PAIRING_TIMEOUT_MS),
    headers: {
      accept: 'application/json',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })

  return { status: response.status, body: await readCapped(response).catch(() => null) }
}

export async function revokeBinding(
  acpUrl: string,
  controlKey: string,
  fetchImpl: Fetch = fetch,
): Promise<boolean> {
  try {
    const { status } = await request(fetchImpl, acpUrl, '/_openab/bindings/self/revoke', {
      method: 'POST',
      bearer: controlKey,
    })

    return (status >= 200 && status < 300) || status === 401
  } catch {
    return false
  }
}

export async function bindingStatus(
  acpUrl: string,
  key: string,
  fetchImpl: Fetch = fetch,
): Promise<BindingStatus> {
  try {
    const { status, body } = await request(fetchImpl, acpUrl, '/_openab/bindings/self', {
      method: 'GET',
      bearer: key,
    })

    if (status === 401) return 'revoked'
    if (status < 200 || status >= 300) return 'unknown'
    const state = (body as { state?: unknown } | null)?.state

    return state === 'active' || state === 'pending' ? state : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Best effort: an unreachable runtime keeps a binding nobody holds the keys to any more. */
export async function revokePairedBinding(
  doc: { url: string; pairing?: RuntimePairing; controlKeyEnvelope?: EncryptedEnvelope },
  fetchImpl: Fetch = fetch,
): Promise<void> {
  const controlKey = doc.pairing ? storedAuthKey(doc.controlKeyEnvelope) : null

  if (controlKey) await revokeBinding(doc.url, controlKey, fetchImpl)
}
