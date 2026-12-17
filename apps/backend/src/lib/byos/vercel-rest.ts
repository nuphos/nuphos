import { config } from '@/config'
import { AppError } from '@/lib/errors'

import { forgetVercelToken, vercelAccessToken } from './vercel-token'

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'
// `path` placeholders consume the argument of the same name. `query` names the
// arguments sent in the query string of a non-GET call; the rest go in the body
// (GET: all in the query). teamId/team_id/slug always go in the query.
type Route = { method: Method; path: string; query?: string[]; unscoped?: boolean }

const R = (method: Method, path: string, query?: string[], unscoped?: boolean): Route => ({
  method,
  path,
  query,
  unscoped,
})

// Vercel REST endpoints behind the allow-listed tools. Tool names and argument
// shapes stay as the agent skill documents them.
const ROUTES: Record<string, Route> = {
  VERCEL_GET_AUTH_USER: R('GET', '/v2/user', [], true),
  VERCEL_LIST_TEAMS: R('GET', '/v2/teams', [], true),
  VERCEL_LIST_PROJECTS: R('GET', '/v10/projects'),
  VERCEL_GET_PROJECT: R('GET', '/v9/projects/{projectIdOrName}'),
  VERCEL_GET_DEPLOYMENTS: R('GET', '/v6/deployments'),
  VERCEL_GET_DEPLOYMENT: R('GET', '/v13/deployments/{idOrUrl}'),
  VERCEL_GET_DEPLOYMENT_EVENTS2: R('GET', '/v3/deployments/{idOrUrl}/events'),
  VERCEL_GET_RUNTIME_LOGS: R(
    'GET',
    '/v1/projects/{projectId}/deployments/{deploymentId}/runtime-logs',
  ),
  VERCEL_LIST_DOMAINS: R('GET', '/v5/domains'),
  VERCEL_GET_PROJECT_DOMAINS: R('GET', '/v9/projects/{idOrName}/domains'),
  VERCEL_GET_DOMAIN_CONFIG: R('GET', '/v6/domains/{domain}/config'),
  VERCEL_LIST_DNS_RECORDS: R('GET', '/v4/domains/{domain}/records'),
  VERCEL_GET_STORAGE_STORE: R('GET', '/v1/storage/stores/{id}'),
  VERCEL_CREATE_PROJECT2: R('POST', '/v11/projects'),
  VERCEL_UPDATE_PROJECT2: R('PATCH', '/v9/projects/{idOrName}'),
  VERCEL_CREATE_NEW_DEPLOYMENT: R('POST', '/v13/deployments', [
    'forceNew',
    'skipAutoDetectionConfirmation',
  ]),
  VERCEL_CANCEL_DEPLOYMENT: R('PATCH', '/v12/deployments/{id}/cancel'),
  VERCEL_REQUEST_PROMOTE: R('POST', '/v10/projects/{projectId}/promote/{deploymentId}'),
  VERCEL_REQUEST_ROLLBACK: R('POST', '/v1/projects/{project_id}/rollback/{deployment_id}', [
    'description',
  ]),
  VERCEL_ADD_PROJECT_DOMAIN: R('POST', '/v10/projects/{idOrName}/domains'),
  VERCEL_VERIFY_PROJECT_DOMAIN: R('POST', '/v9/projects/{idOrName}/domains/{domain}/verify'),
  VERCEL_UPDATE_PROJECT_DOMAIN: R('PATCH', '/v9/projects/{idOrName}/domains/{domain}'),
  VERCEL_REMOVE_PROJECT_DOMAIN: R('DELETE', '/v9/projects/{idOrName}/domains/{domain}', [
    'removeRedirects',
  ]),
  VERCEL_CREATE_DNS_RECORD: R('POST', '/v2/domains/{domain}/records'),
  VERCEL_UPDATE_DNS_RECORD: R('PATCH', '/v1/domains/records/{recordId}'),
  VERCEL_DELETE_DNS_RECORD: R('DELETE', '/v2/domains/{domain}/records/{recordId}'),
  VERCEL_ADD_ENVIRONMENT_VARIABLE: R('POST', '/v10/projects/{idOrName}/env', ['upsert']),
  VERCEL_EDIT_PROJECT_ENV: R('PATCH', '/v9/projects/{idOrName}/env/{id}'),
  VERCEL_DELETE_PROJECT_ENV: R('DELETE', '/v9/projects/{idOrName}/env/{id}', [
    'customEnvironmentId',
  ]),
  VERCEL_CREATE_BLOB_STORE: R('POST', '/v1/storage/stores/blob'),
  VERCEL_CONNECT_BLOB_STORE: R('POST', '/v1/storage/stores/{storeId}/connections'),
}

// Argument values are validated strings, numbers and booleans, so this is their plain text.
const plain = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))

const REQUEST_TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

export function vercelRestRequest(
  tool: string,
  args: Record<string, unknown>,
  teamId: string | null,
) {
  const route = ROUTES[tool]

  if (!route) throw new AppError(400, 'vercel_tool_not_allowed', 'Unsupported Vercel tool')
  const rest = { ...args }
  const query = new URLSearchParams()
  const take = (key: string) => {
    const value = rest[key]

    delete rest[key]

    return value
  }
  const path = route.path.replaceAll(/\{(\w+)\}/gu, (_, key: string) =>
    encodeURIComponent(plain(take(key))),
  )
  const scope = take('teamId') ?? take('team_id')
  const slug = take('slug')

  if (scope ?? slug) {
    if (scope) query.set('teamId', plain(scope))
    if (slug) query.set('slug', plain(slug))
  } else if (teamId && !route.unscoped) {
    query.set('teamId', teamId)
  }
  for (const key of route.query ?? []) {
    const value = take(key)

    if (value !== undefined) query.set(key, plain(value))
  }
  if (route.method === 'GET') {
    for (const [key, value] of Object.entries(rest)) query.set(key, plain(value))
  }
  const body =
    route.method === 'POST' || route.method === 'PATCH' ? JSON.stringify(rest) : undefined

  return { method: route.method, path: query.size ? `${path}?${query.toString()}` : path, body }
}

// Runtime logs can stream for a long time: stop at the size cap or the timeout and keep what arrived.
async function readCapped(response: Response, streaming: boolean) {
  const chunks: Uint8Array[] = []
  let size = 0

  try {
    for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
      chunks.push(chunk)
      size += chunk.length
      if (size > MAX_RESPONSE_BYTES) {
        if (!streaming)
          throw new AppError(502, 'vercel_response_too_large', 'Vercel response is too large')
        break
      }
    }
  } catch (error) {
    if (!streaming || error instanceof AppError) throw error
  }

  return Buffer.concat(chunks).toString('utf8')
}

// Runtime logs come back as one JSON object per line; everything else is plain JSON.
function parseBody(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
      .split('\n')
      .filter((line) => line.trim())
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as unknown]
        } catch {
          return []
        }
      })
  }
}

/** Calls the Vercel REST API for a tool with the installation's short-lived token; returns the response data. */
export async function vercelRestCall(
  installationId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  // Vercel rejects a token it no longer honours with a 401 or a 403 `invalidToken`. Renew and retry once.
  for (let attempt = 0; ; attempt++) {
    const access = await vercelAccessToken(installationId)
    const request = vercelRestRequest(tool, args, access.teamId)
    let response: Response

    try {
      response = await fetch(`${config.byos.vercel.apiBaseUrl}${request.path}`, {
        method: request.method,
        headers: {
          authorization: `Bearer ${access.token}`,
          ...(request.body && { 'content-type': 'application/json' }),
        },
        body: request.body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new AppError(502, 'vercel_unreachable', 'Vercel could not be reached', undefined, {
        cause: error,
      })
    }

    const data = parseBody(await readCapped(response, tool === 'VERCEL_GET_RUNTIME_LOGS'))

    if (response.ok) return data

    const error = (data as { error?: { code?: unknown; invalidToken?: unknown } } | null)?.error
    const code = typeof error?.code === 'string' ? error.code : 'unknown'
    const rejected = response.status === 401 || error?.invalidToken === true

    if (rejected) forgetVercelToken(installationId)
    if (rejected && attempt === 0) continue
    if (rejected || code === 'integration_configuration_disabled') {
      throw new AppError(
        403,
        'vercel_reconnect_required',
        'Vercel no longer accepts this connection; connect Vercel again and remove this one',
      )
    }
    if (response.status === 403) {
      throw new AppError(
        403,
        'vercel_permission_denied',
        `Vercel denied this call: the connection or the Vercel account lacks the required permission or scope (${code}).`,
      )
    }

    // Vercel's message text can echo request values, so only the status and code go out.
    throw new AppError(
      response.status === 429 ? 429 : 502,
      'vercel_tool_failed',
      `Vercel could not complete this call (${String(response.status)} ${code}).`,
    )
  }
}
