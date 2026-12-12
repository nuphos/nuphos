import { isThrottlingError, isTransientError } from '@smithy/service-error-classification'

// Match Hono's registered route template, never a user-supplied URL segment.
// A numeric status from another integration must not opt it into this policy.
const cloudRoute =
  /^\/(?:(?:agent-sessions\/)?:sessionId\/)?teams\/:teamId\/(?:(aws|azure|aliyun|tencent|huawei|volcengine|cloudflare|hetzner|linode)-accounts|gcp-projects)(?:\/|$)/

function accessDeniedCode(provider: string) {
  if (provider === 'gcp') return 'gcp_permission_denied'
  if (provider === 'azure') return 'azure_authorization_failed'

  return `${provider}_access_denied`
}

function cloudResponse(provider: string, status: number) {
  switch (status) {
    case 401:
    case 403:
      // A 401 or 403 would suggest the caller's Nuphos session failed.
      return {
        status: 409,
        code: accessDeniedCode(provider),
      } as const
    case 404:
      return {
        status: 404,
        code: provider === 'aws' ? 'aws_resource_not_found' : `${provider}_not_found`,
      } as const
    case 409:
    case 412:
      return { status: 409, code: `${provider}_conflict` } as const
    default:
      return {
        status: 400,
        code: provider === 'gcp' ? 'gcp_invalid_argument' : `${provider}_invalid_request`,
      } as const
  }
}

type CloudError = {
  code?: number | string
  status?: number
  name?: string
  $metadata?: { httpStatusCode?: number }
  $response?: { headers?: Record<string, string> }
  response?: {
    status?: number
    data?: { error?: { status?: string } }
    headers?: Headers | Record<string, string>
  }
}

function retryAfter(err: CloudError) {
  const headers = err.response?.headers ?? err.$response?.headers

  if (!headers) return
  const value =
    typeof headers.get === 'function'
      ? headers.get('retry-after')
      : ((headers as Record<string, string>)['retry-after'] ??
        (headers as Record<string, string>)['Retry-After'])

  if (
    typeof value === 'string' &&
    !/[\r\n]/.test(value) &&
    (/^\d+$/.test(value) || Number.isFinite(Date.parse(value)))
  )
    return value
}

type CloudResponse = {
  status: 400 | 404 | 409 | 503
  code: string
  upstreamStatus: number
  provider?: string
  providerCode?: string
  retryAfter?: string
}

function classify(provider: string, upstreamStatus: number, err: object) {
  const aws = provider === 'aws' ? (err as Parameters<typeof isThrottlingError>[0]) : undefined

  if (upstreamStatus === 429 || (aws && isThrottlingError(aws))) {
    return { status: 503, code: 'cloud_rate_limited' } as const
  }
  if (upstreamStatus === 408 || (aws && isTransientError(aws))) {
    return { status: 503, code: 'cloud_transient_error' } as const
  }

  return cloudResponse(provider, upstreamStatus)
}

function providerErrorCode(e: CloudError) {
  return e.response?.data?.error?.status ?? (typeof e.code === 'string' ? e.code : e.name)
}

export function cloudErrorResponse(err: unknown, route: string): CloudResponse | undefined {
  if (typeof err !== 'object' || err === null) return
  const e = err as CloudError
  const upstreamStatus = [e.$metadata?.httpStatusCode, e.response?.status, e.status, e.code].find(
    (value): value is number => typeof value === 'number',
  )

  if (!upstreamStatus || upstreamStatus < 400 || upstreamStatus >= 500) return

  const match = cloudRoute.exec(route)

  if (!match) return { status: 503, code: 'cloud_api_error', upstreamStatus } as const

  const provider = match[1] ?? 'gcp'
  const response = classify(provider, upstreamStatus, err)

  return {
    ...response,
    upstreamStatus,
    provider,
    providerCode: providerErrorCode(e),
    retryAfter: response.status === 503 ? retryAfter(e) : undefined,
  }
}
