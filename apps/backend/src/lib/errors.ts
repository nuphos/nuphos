import { HTTPException } from 'hono/http-exception'
import { routePath } from 'hono/route'
import { ZodError } from 'zod'

import { cloudErrorResponse } from '@/lib/cloud-errors'
import { errorTelemetryProperties, logError } from '@/lib/observability'
import { captureException } from '@/lib/posthog'

import type { Context, ErrorHandler, NotFoundHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export class AppError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    public code: string,
    message: string,
    public details?: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

// Distinct from the `not_found` handlers raise for missing records: this one
// means the client asked for a route that doesn't exist (version skew), and its
// message is a routing diagnostic. Clients key on the code to keep it off
// screen — see decideErrorToast in apps/desktop/src/api.ts.
export const notFoundHandler: NotFoundHandler = (c: Context) => {
  rememberErrorCode(c, 'route_not_found')

  return c.json(
    {
      error: {
        code: 'route_not_found',
        message: `Route ${c.req.method} ${c.req.path} not found`,
        requestId: c.get('requestId'),
      },
    },
    404,
  )
}

export const errorHandler: ErrorHandler = (err, c) => {
  if (err instanceof AppError) {
    captureHttpError(err, c, err.status, err.code)
    // A WebSocket client sees the status and headers of a refused handshake, never its body.
    if (c.req.header('upgrade'))
      c.header('x-nuphos-refusal', encodeURIComponent(err.message.slice(0, 300).toWellFormed()))

    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
          requestId: c.get('requestId'),
        },
      },
      edgeSafeStatus(err.status),
    )
  }
  if (err instanceof HTTPException) {
    captureHttpError(err, c, err.status, 'http_exception')

    return c.json(
      { error: { code: 'http_exception', message: err.message, requestId: c.get('requestId') } },
      edgeSafeStatus(err.status),
    )
  }
  if (err instanceof ZodError) {
    rememberErrorCode(c, 'validation_error')

    return c.json(
      {
        error: {
          code: 'validation_error',
          message: 'Invalid input',
          details: err.flatten(),
          requestId: c.get('requestId'),
        },
      },
      400,
    )
  }
  // Hono's error when Bun's server.upgrade refuses, which it does once the client has
  // already gone (a computer redialing its tunnel). The client left, so this is no 5xx.
  if (err instanceof Error && err.message === 'Failed to upgrade WebSocket') {
    rememberErrorCode(c, 'client_closed')

    return new Response(null, { status: 499 })
  }
  const cloud = cloudErrorResponse(err, routePath(c))

  if (cloud) {
    const { code, status, upstreamStatus } = cloud

    rememberErrorCode(c, code)
    logError('http.cloud_api_error', err, {
      context: c,
      status,
      error_code: code,
      upstream_status: upstreamStatus,
      provider: cloud.provider,
      provider_code: cloud.providerCode,
    })
    if (cloud.retryAfter) c.header('Retry-After', cloud.retryAfter)

    return c.json(
      {
        error: {
          code,
          message: err instanceof Error ? err.message : String(err),
          upstreamStatus,
          requestId: c.get('requestId'),
        },
      },
      status,
    )
  }

  captureHttpError(err, c, 500, 'internal_error')

  return c.json(
    {
      error: {
        code: 'internal_error',
        message: 'Internal server error',
        requestId: c.get('requestId'),
      },
    },
    500,
  )
}

// Cloudflare replaces an origin's 502 and 504 with its own "error code: 502"
// page, dropping this JSON (the actual reason); passing them through is an
// Enterprise-only zone setting. 503 is passed through and stays a retryable
// 5xx, so our own upstream failures answer with it instead.
function edgeSafeStatus(status: ContentfulStatusCode): ContentfulStatusCode {
  return status === 502 || status === 504 ? 503 : status
}

const ERROR_CODE_KEY = 'errorCode'

function rememberErrorCode(c: Context, code: string): void {
  c.set(ERROR_CODE_KEY, code)
}

/** The error code this request answered with, for the access log. */
export function responseErrorCode(c: Context): string | undefined {
  const code: unknown = c.get(ERROR_CODE_KEY)

  return typeof code === 'string' ? code : undefined
}

function captureHttpError(err: unknown, c: Context, status: number, code: string): void {
  rememberErrorCode(c, code)
  if (status < 500) return
  const userId = c.get('userId')

  // A feature this deployment never set up, or GitHub being down, is not a
  // server fault, so it stays out of error-level alerting and Error Tracking.
  if (code.endsWith('_not_configured') || code === 'github_unavailable') {
    logError('http.request.error', err, { context: c, status, error_code: code }, 'warn')

    return
  }
  logError('http.request.error', err, { context: c, status, error_code: code })
  captureException(err, {
    source: 'http.request',
    distinctId: typeof userId === 'string' ? userId : undefined,
    context: c,
    properties: {
      ...errorTelemetryProperties(err),
      status,
      error_code: code,
    },
  })
}
