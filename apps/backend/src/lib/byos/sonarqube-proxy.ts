import { AppError } from '@/lib/errors'

import { SonarqubeApiError } from './sonarqube-network'
import { defaultRequestDependencies } from './sonarqube-request'

import type { SonarqubeCredentials, SonarqubeRequestDependencies } from './sonarqube-request'

const PROXY_TIMEOUT_MS = 30_000
const MAX_PROXY_BODY_BYTES = 1_048_576
const DISALLOWED_CHARS_RE = /[%\\;?#]/u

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
// This proxy sends Accept-Encoding: identity, so stripping content-encoding prevents
// mismatched headers when the response passes through downstream middleware.
const STRIP_RESPONSE_HEADERS = new Set(['set-cookie', 'content-encoding'])

export const SONARQUBE_PROXY_READ_PATHS = new Set<string>([
  'api/components/search',
  'api/components/show',
  'api/components/tree',
  'api/issues/search',
  'api/issues/changelog',
  'api/issues/tags',
  'api/issues/authors',
  'api/hotspots/search',
  'api/hotspots/show',
  'api/rules/search',
  'api/rules/show',
  'api/sources/lines',
  'api/sources/show',
  'api/sources/raw',
  'api/measures/component',
  'api/measures/component_tree',
  'api/qualitygates/project_status',
  'api/qualitygates/show',
  'api/qualitygates/list',
  'api/project_analyses/search',
  'api/project_branches/list',
  'api/project_pull_requests/list',
  'api/ce/task',
  'api/ce/activity',
  'api/ce/component',
])

export const SONARQUBE_PROXY_WRITE_PATHS = new Set<string>([
  'api/issues/do_transition',
  'api/issues/assign',
  'api/issues/add_comment',
  'api/issues/edit_comment',
  'api/issues/delete_comment',
  'api/issues/set_tags',
  'api/issues/set_severity',
  'api/issues/set_type',
  'api/issues/bulk_change',
  'api/hotspots/change_status',
  'api/hotspots/assign',
  'api/hotspots/add_comment',
  'api/hotspots/edit_comment',
  'api/hotspots/delete_comment',
])

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)

    if (code <= 0x20 || code === 0x7f) return true
  }

  return /\s/u.test(value)
}

export function blockedSonarqubeProxyPathReason(method: string, rawPath: string): string | null {
  const normalizedMethod = method.toUpperCase()

  if (normalizedMethod !== 'GET' && normalizedMethod !== 'POST') {
    return `HTTP method ${normalizedMethod} is not allowed on the SonarQube proxy.`
  }

  const trimmed = rawPath.replace(/^\/+/u, '')

  if (!trimmed) return 'Proxy path must name an allow-listed SonarQube /api/* endpoint.'
  if (hasControlOrSpace(trimmed) || DISALLOWED_CHARS_RE.test(trimmed)) {
    return 'Proxy path contains disallowed characters.'
  }

  const segments = trimmed.split('/')

  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return 'Proxy path contains empty or traversal segments.'
  }

  const exactPath = segments.join('/')
  const allowed =
    normalizedMethod === 'GET' ? SONARQUBE_PROXY_READ_PATHS : SONARQUBE_PROXY_WRITE_PATHS

  if (!allowed.has(exactPath)) {
    return `SonarQube ${normalizedMethod} /${exactPath} is not in the proxy allow-list.`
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
  const method = input.method.toUpperCase()
  const blocked = blockedSonarqubeProxyPathReason(method, input.upstreamPath)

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

  const headers = new Headers({
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
  })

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
      method,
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
