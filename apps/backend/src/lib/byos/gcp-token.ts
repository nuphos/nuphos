import { config } from '@/config'

import type { Impersonated } from 'google-auth-library'

/**
 * When the client's current access token expires. Read it after `getAccessToken()`;
 * the configured lifetime from now is the fallback when the client has no expiry.
 */
export function impersonatedTokenExpiry(client: Impersonated): Date {
  const expiry = client.credentials.expiry_date

  return new Date(expiry ?? Date.now() + config.byos.gcp.tokenLifetimeSec * 1000)
}
