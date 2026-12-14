import { composioRequest as call } from '@/lib/composio'

/** The account email in Google's userinfo response, for toolkits whose tools do not return a profile. */
export const USERINFO_EMAIL = (d: unknown) => (d as { email?: unknown }).email

/** Google's userinfo call, made through the connection, for toolkits that have no profile tool. */
export async function proxyGoogleUserinfo(
  connectedAccountId: string,
  composioUserId: string,
): Promise<{ successful: boolean; data: unknown; error: null }> {
  const res = await call<{ data?: unknown; status?: number }>('POST', '/tools/execute/proxy', {
    connected_account_id: connectedAccountId,
    user_id: composioUserId,
    endpoint: 'https://www.googleapis.com/oauth2/v3/userinfo',
    method: 'GET',
  })

  return { successful: res.status === 200, data: res.data, error: null }
}
