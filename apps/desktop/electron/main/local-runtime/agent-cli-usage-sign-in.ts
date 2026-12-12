import path from 'node:path'

import { readJson } from './agent-cli.ts'
import { LOGIN_FILE } from './providers.ts'

export type UsageRequest = { url: string; headers: Record<string, string>; post?: true }

/** Cursor's dashboard answers the CLI's own sign-in with the plan's used percent
 *  and the billing cycle's end. */
export async function cursorUsageRequest(home: string): Promise<UsageRequest | null> {
  const auth = await readJson(path.join(home, LOGIN_FILE.cursor ?? ''))

  if (typeof auth?.accessToken !== 'string' || !auth.accessToken) return null

  return {
    url: 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
    headers: {
      authorization: `Bearer ${auth.accessToken}`,
      'content-type': 'application/json',
      'connect-protocol-version': '1',
      'x-cursor-client-type': 'cli',
    },
    post: true,
  }
}

/** CodeBuddy's credits for the account its own sign-in file names. The token only
 *  goes to the sign-in's own CodeBuddy site. */
export async function codebuddyUsageRequest(home: string): Promise<UsageRequest | null> {
  const file = await readJson(path.join(home, LOGIN_FILE.codebuddy ?? ''))
  const auth = file?.auth as { accessToken?: unknown; domain?: unknown } | undefined
  const uid = (file?.account as { uid?: unknown } | undefined)?.uid
  const host = typeof auth?.domain === 'string' ? auth.domain.toLowerCase() : ''

  if (typeof auth?.accessToken !== 'string' || !auth.accessToken) return null
  if (typeof uid !== 'string' && typeof uid !== 'number') return null
  if (!/^([a-z0-9-]+\.)*codebuddy\.(ai|cn)$/u.test(host)) return null

  return {
    url: `https://${host}/billing/meter/get-user-resource-summary`,
    headers: {
      authorization: `Bearer ${auth.accessToken}`,
      'content-type': 'application/json',
      'x-user-id': String(uid),
      'x-domain': host,
      'x-product': 'SaaS',
    },
    post: true,
  }
}
