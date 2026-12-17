import { config } from '@/config'
import { AppError } from '@/lib/errors'

// Vercel's short-lived access tokens last one hour and have no refresh token:
// the backend asks for a new one with client_credentials + installation_id
// (docs: vercel.com/docs/integrations/create-integration/short-lived-access-tokens).
const REFRESH_MARGIN_MS = 5 * 60_000
const REQUEST_TIMEOUT_MS = 15_000

const cache = new Map<string, { token: string; teamId: string | null; expiresAt: number }>()
const inflight = new Map<string, Promise<VercelAccess>>()

export type VercelAccess = { token: string; teamId: string | null }

function credentials() {
  const { clientId, clientSecret } = config.byos.vercel

  if (!clientId || !clientSecret) {
    throw new AppError(503, 'vercel_not_configured', 'Vercel integration is not configured')
  }

  return { clientId, clientSecret }
}

async function tokenRequest(form: Record<string, string>, invalidGrant: string) {
  const { clientId, clientSecret } = credentials()
  let response: Response

  try {
    response = await fetch(`${config.byos.vercel.apiBaseUrl}/v2/oauth/access_token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...form }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new AppError(502, 'vercel_unreachable', 'Vercel token request failed', undefined, {
      cause: error,
    })
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null

  if (response.ok && typeof body?.access_token === 'string') return body

  const error = typeof body?.error === 'string' ? body.error : ''

  // The installation was removed or disabled: only a new install fixes it.
  if (error === 'invalid_grant') {
    throw new AppError(403, 'vercel_reconnect_required', invalidGrant)
  }

  // Wrong secret, disabled integration, or "Access Tokens" setting off: our config.
  if (error === 'invalid_client' || error === 'unauthorized_client') {
    throw new AppError(503, 'vercel_not_configured', 'Vercel integration credentials are rejected')
  }

  throw new AppError(502, 'vercel_token_failed', `Vercel token request failed (${response.status})`)
}

/** Exchanges the one-time install code. Only the ids are kept; the token it returns is dropped. */
export async function exchangeVercelCode(code: string, redirectUri: string) {
  const body = await tokenRequest(
    { code, redirect_uri: redirectUri },
    'Vercel rejected the install code. Start the connection again.',
  )

  if (typeof body.installation_id !== 'string') {
    throw new AppError(502, 'vercel_token_failed', 'Vercel did not return an installation id')
  }

  return {
    installationId: body.installation_id,
    teamId: typeof body.team_id === 'string' ? body.team_id : null,
    userId: typeof body.user_id === 'string' ? body.user_id : null,
  }
}

/** A valid access token (and the team it is scoped to) for the installation, renewed when under five minutes remain. */
export async function vercelAccessToken(installationId: string): Promise<VercelAccess> {
  const hit = cache.get(installationId)

  if (hit && hit.expiresAt - Date.now() > REFRESH_MARGIN_MS) return hit

  const pending = inflight.get(installationId)

  if (pending) return pending

  const request = (async () => {
    const body = await tokenRequest(
      { grant_type: 'client_credentials', installation_id: installationId },
      'Vercel installation was removed or disabled. Reconnect Vercel.',
    ).catch((error: unknown) => {
      // Still valid inside the refresh margin: use it rather than fail on a transient error.
      if (
        hit &&
        hit.expiresAt > Date.now() &&
        !(error instanceof AppError && error.status === 403)
      ) {
        return null
      }

      throw error
    })

    if (!body) return hit!

    const token = body.access_token as string
    const ttl = typeof body.expires_in === 'number' ? body.expires_in * 1000 : 3_600_000

    const teamId = typeof body.team_id === 'string' ? body.team_id : null

    cache.set(installationId, { token, teamId, expiresAt: Date.now() + ttl })

    return { token, teamId }
  })().finally(() => inflight.delete(installationId))

  inflight.set(installationId, request)

  return request
}

/** Drops the cached token after Vercel rejected it, so the next call renews. */
export function forgetVercelToken(installationId: string) {
  cache.delete(installationId)
}
