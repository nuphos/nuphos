import { decryptTeableSecret } from '@/lib/byos/secrets'
import { blockedUrlReason, pinnedFetch } from '@/lib/net/safe-outbound'
import { teamByosBindings } from '@/models'

import type { TeableAccountBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Teable public API (help.teable.ai/en/api-doc/token). Auth is a personal
// access token sent as `Authorization: Bearer <token>`; no OAuth. Teable Cloud
// serves it at app.teable.ai/api, a self-hosted instance at its own /api URL.
export const TEABLE_CLOUD_BASE_URL = 'https://app.teable.ai/api'
const FETCH_TIMEOUT_MS = 30_000

export class TeableApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'TeableApiError'
  }
}

export type TeableCredentials = {
  baseUrl: string
  token: string
}

/** Blank means Teable Cloud; anything else must be a public http(s) URL. */
export function resolveTeableBaseUrl(input: string | undefined): string {
  const trimmed = input?.trim()

  if (!trimmed) return TEABLE_CLOUD_BASE_URL

  const reason = blockedUrlReason(trimmed)

  if (reason) throw new Error(`Teable base URL refused: ${reason}`)

  let end = trimmed.length

  while (trimmed[end - 1] === '/') end--

  return trimmed.slice(0, end)
}

export async function findTeableAccount(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<TeableAccountBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { teableAccounts: 1 } },
  )

  return (doc?.teableAccounts ?? []).find((b) => b.id.equals(bindingId)) ?? null
}

export function credentialsFromBinding(binding: TeableAccountBinding): TeableCredentials {
  return {
    baseUrl: binding.baseUrl,
    token: decryptTeableSecret(binding.encryptedToken),
  }
}

// Never reflect the upstream body: the host is team-configured, so its
// response is not ours to relay.
async function teableGet<T>(creds: TeableCredentials, path: string): Promise<T> {
  const res = await pinnedFetch(`${creds.baseUrl}${path}`, {
    headers: {
      Authorization: `Bearer ${creds.token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })

  if (!res.ok) {
    await res.body?.cancel()
    throw new TeableApiError(res.status, `Teable API error: HTTP ${String(res.status)}`)
  }

  return res.json() as Promise<T>
}

export type TeableBase = {
  id: string
  name: string
  spaceId: string
}

export async function listTeableBases(creds: TeableCredentials): Promise<TeableBase[]> {
  const body = await teableGet<TeableBase[] | null>(creds, '/base/access/all')

  return (Array.isArray(body) ? body : []).map(({ id, name, spaceId }) => ({ id, name, spaceId }))
}
