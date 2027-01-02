import {
  isRuntimeAuthRequired,
  runtimeUsageExhaustedMessage,
} from '@/lib/claude-code-preview/acp-refusal-notice'
import { normalizeError, sanitizeProperties } from '@/lib/observability-sanitize'
import { recordTelemetryEvent } from '@/lib/telemetry/window'
import { redactPath } from '@/otel/url'

import type { ObservabilityProperties, Primitive } from '@/lib/observability-sanitize'
import type { Context } from 'hono'

export {
  describeUnknown,
  errorMessage,
  normalizeError,
  sanitizeProperties,
} from '@/lib/observability-sanitize'
export type { ObservabilityProperties } from '@/lib/observability-sanitize'

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/**
 * A plan refusing to start a computer, an agent out of usage or refused its sign-in, or a user's
 * own model endpoint being down (`promptFailure` marks it): no page.
 */
function levelFor(error: unknown, level: LogLevel): LogLevel {
  const code = (error as { code?: unknown } | null | undefined)?.code

  // The plan refusal itself already logged a warning.
  if (code === 'box_vcpu_limit') return 'info'

  // Not `turnFailureCause`: it reads `AppError`, whose module imports this one.
  const forAPerson =
    runtimeUsageExhaustedMessage(error) ||
    isRuntimeAuthRequired(error) ||
    (error as { ownEndpointDown?: boolean } | null | undefined)?.ownEndpointDown ||
    String(code).endsWith('runtime_login_required')

  return forAPerson ? 'warn' : level
}

/** Masked and cut here: some callers send these straight to a client. */
export function errorTelemetryProperties(error: unknown): Record<string, Primitive | Primitive[]> {
  return sanitizeProperties(normalizeError(error))
}

function contextValue(context: Context | undefined, key: string): string | undefined {
  if (!context) return undefined
  const value = (context as Context & { get(name: string): unknown }).get(key)

  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function requestContext(context: Context | undefined): Record<string, Primitive | Primitive[]> {
  if (!context) return {}

  return sanitizeProperties({
    request_id: contextValue(context, 'requestId'),
    user_id: contextValue(context, 'userId'),
    team_id: contextValue(context, 'teamId'),
    method: context.req.method,
    path: redactPath(context.req.path),
  })
}

export function logEvent(
  level: LogLevel,
  event: string,
  properties?: ObservabilityProperties,
): void {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizeProperties(properties),
  }
  const line = JSON.stringify(payload)

  recordTelemetryEvent(event, properties)

  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

export function logError(
  event: string,
  error: unknown,
  properties?: ObservabilityProperties & { context?: Context },
  level: 'warn' | 'error' = 'error',
): void {
  logEvent(levelFor(error, level), event, {
    ...normalizeError(error),
    ...requestContext(properties?.context),
    ...properties,
    context: undefined,
  })
}
