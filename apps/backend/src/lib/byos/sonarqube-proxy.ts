import { AppError } from '@/lib/errors'

import { SonarqubeApiError } from './sonarqube-network'
import { defaultRequestDependencies } from './sonarqube-request'

import type { SonarqubeCredentials, SonarqubeRequestDependencies } from './sonarqube-request'

const PROXY_TIMEOUT_MS = 30_000
const MAX_PROXY_BODY_BYTES = 1_048_576
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/iu

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)

    if (code <= 0x20 || code === 0x7f) return true
  }

  return /\s/u.test(value)
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
])

const FORWARD_REQUEST_HEADERS = new Set(['accept', 'accept-language', 'content-type'])
const STRIP_RESPONSE_HEADERS = new Set(['set-cookie', 'content-encoding'])

// Blocked SonarQube Web API prefixes covering token management, user/group
// accounts, permission administration, system controls, secrets/integrations,
// webhooks, plugins, and destructive project deletion.
const BLOCKED_API_PREFIXES = [
  'api/user_tokens',
  'api/users',
  'api/user_groups',
  'api/permissions',
  'api/system',
  'api/settings',
  'api/authentication',
  'api/alm_settings',
  'api/alm_integrations',
  'api/webhooks',
  'api/plugins',
  'api/marketplace',
  'api/editions',
  'api/license',
  'api/projects/delete',
  'api/projects/bulk_delete',
  'api/v2/users-management',
  'api/v2/authorizations',
  'api/v2/system',
  'api/v2/dop-translation',
  'api/v2/marketplace',
  'api/v2/entitlements',
] as const

export function blockedSonarqubeProxyPathReason(rawPath: string): string | null {
  const trimmed = rawPath.replace(/^\/+/u, '')

  if (!trimmed) return 'Proxy path must target a SonarQube /api/* endpoint.'
  if (hasControlOrSpace(trimmed)) return 'Proxy path contains invalid characters.'
  if (trimmed.includes('?') || trimmed.includes('#') || trimmed.includes('\\')) {
    return 'Proxy path contains disallowed characters.'
  }
  if (ENCODED_TRAVERSAL_RE.test(trimmed)) {
    return 'Proxy path contains disallowed percent-encoded separators.'
  }

  let decoded: string

  try {
    decoded = decodeURIComponent(decodeURIComponent(trimmed))
  } catch {
    return 'Proxy path contains invalid percent encoding.'
  }

  for (const candidate of [trimmed, decoded]) {
    const segments = candidate.split('/')

    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      return 'Proxy path contains empty or traversal segments.'
    }
  }

  const normalized = decoded.toLowerCase()

  if (!normalized.startsWith('api/') || normalized.split('/').length < 2) {
    return 'SonarQube proxy only forwards /api/* endpoints.'
  }

  for (const prefix of BLOCKED_API_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return `SonarQube endpoint /${prefix}/* is blocked by the proxy policy.`
    }
  }

  return null
}

export function toSonarqubeProxyResponse(upstreamRes: Response): Response {
  const respHeaders = new Headers()

  for (const [k, v] of upstreamRes.headers) {
    const lower = k.toLowerCase()

    if (HOP_BY_HOP.has(lower) || STRIP_RESPONSE_HEADERS.has(lower)) continue
    respHeaders.set(k, v)
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: respHeaders,
  })
}

export async function proxySonarqubeRequest(
  credentials: SonarqubeCredentials,
  input: {
    method: string
    upstreamPath: string
    search?: string
    headers?: Headers
    body?: Uint8Array
  },
  dependencies: SonarqubeRequestDependencies = defaultRequestDependencies,
): Promise<Response> {
  const blocked = blockedSonarqubeProxyPathReason(input.upstreamPath)

  if (blocked) {
    throw new AppError(403, 'sonarqube_proxy_path_blocked', blocked)
  }
  if (input.body && input.body.byteLength > MAX_PROXY_BODY_BYTES) {
    throw new AppError(
      413,
      'sonarqube_proxy_body_too_large',
      'SonarQube proxy request body exceeds the 1 MiB limit.',
    )
  }

  const normalizedPath = input.upstreamPath.replace(/^\/+/u, '')
  const base = credentials.baseUrl.replace(/\/$/u, '')
  const search = input.search ?? ''
  const upstreamUrl = new URL(`${base}/${normalizedPath}${search}`)

  const headers = new Headers({ Accept: 'application/json' })

  if (input.headers) {
    for (const [k, v] of input.headers) {
      if (FORWARD_REQUEST_HEADERS.has(k.toLowerCase())) headers.set(k, v)
    }
  }
  headers.set('Authorization', `Bearer ${credentials.token}`)

  const controller = new AbortController()
  const timeout = setTimeout(() => {
    controller.abort()
  }, PROXY_TIMEOUT_MS)

  try {
    const target = await dependencies.resolveTarget(credentials.baseUrl)
    const upstreamRes = await dependencies.request({
      url: upstreamUrl,
      method: input.method.toUpperCase(),
      headers,
      body: input.body && input.body.byteLength > 0 ? input.body : undefined,
      signal: controller.signal,
      target,
    })

    return toSonarqubeProxyResponse(upstreamRes)
  } catch (err) {
    if (err instanceof AppError || err instanceof SonarqubeApiError) throw err
    const detail = err instanceof Error ? err.message : String(err)

    throw new SonarqubeApiError(`Could not reach SonarQube: ${detail}`, 0, `/${normalizedPath}`)
  } finally {
    clearTimeout(timeout)
  }
}
