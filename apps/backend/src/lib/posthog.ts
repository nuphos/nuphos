import { ObjectId } from 'mongodb'
import { PostHog } from 'posthog-node'

import { config } from '@/config'
import { users } from '@/lib/identity/shared'
import { describeUnknown, logError, sanitizeProperties } from '@/lib/observability'
import { redactSecretsSync } from '@/lib/secrets/scan'
import { redactPath } from '@/otel/url'

import type { ObservabilityProperties } from '@/lib/observability'
import type { Context } from 'hono'

type CaptureExceptionOptions = {
  source: string
  distinctId?: string | null
  context?: Context
  properties?: ObservabilityProperties
}

let client: PostHog | null | undefined

function getClient(): PostHog | null {
  if (!config.posthog.apiKey) return null
  if (client === undefined) {
    client = new PostHog(config.posthog.apiKey, {
      host: config.posthog.host,
      flushAt: 1,
      flushInterval: 5_000,
      disableGeoip: true,
      privacyMode: true,
      enableExceptionAutocapture: false,
    })
  }

  return client
}

/**
 * The usage data setting covers server-side analytics too: nothing is sent about a person who
 * turned it off, nor when the setting cannot be read. Ids that are not accounts are sent as is.
 */
function unlessUsageDataOff(userId: string | null | undefined, send: () => void): void {
  const attempt = () => {
    try {
      send()
    } catch (posthogError) {
      logError('posthog.send_failed', posthogError)
    }
  }

  if (!userId || !/^[a-f0-9]{24}$/i.test(userId)) return attempt()
  const check = async () => {
    const off = await users().countDocuments(
      { _id: new ObjectId(userId), 'usageDataOffDevices.0': { $exists: true } },
      { limit: 1 },
    )

    if (!off) attempt()
  }

  check().catch((error) => logError('posthog.usage_data_check_failed', error))
}

function contextValue(context: Context | undefined, key: string): string | undefined {
  if (!context) return undefined
  const value = (context as Context & { get(name: string): unknown }).get(key)

  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const MAX_CAUSE_DEPTH = 5

/**
 * PostHog builds `$exception_list` from the error's own message, stack and
 * cause chain, none of which pass through `sanitizeProperties`. Hand it a copy
 * whose text went through the same redaction as every structured log line, so
 * a credential an upstream tool echoes into an error message stays out of
 * Error Tracking. The copy keeps the name, so issues still group by type.
 */
export function redactedException(error: unknown, depth = 0): Error {
  if (!(error instanceof Error)) return new Error(redactSecretsSync(describeUnknown(error)))

  const copy = new Error(redactSecretsSync(error.message))

  copy.name = error.name
  copy.stack = typeof error.stack === 'string' ? redactSecretsSync(error.stack) : undefined
  if (error.cause != null && depth < MAX_CAUSE_DEPTH) {
    copy.cause = redactedException(error.cause, depth + 1)
  }

  return copy
}

export function captureException(error: unknown, options: CaptureExceptionOptions): void {
  try {
    const posthog = getClient()

    if (!posthog) return

    const requestId = contextValue(options.context, 'requestId')
    const userId = options.distinctId ?? contextValue(options.context, 'userId')
    const teamId = contextValue(options.context, 'teamId')

    const exception = redactedException(error)
    const properties = {
      source: options.source,
      ...(options.context
        ? {
            method: options.context.req.method,
            path: redactPath(options.context.req.path),
          }
        : {}),
      ...(requestId ? { request_id: requestId } : {}),
      ...(teamId ? { team_id: teamId } : {}),
      ...sanitizeProperties(options.properties),
    }

    unlessUsageDataOff(userId, () => {
      posthog.captureException(exception, userId ?? 'atlas-backend', properties)
    })
  } catch (posthogError) {
    logError('posthog.capture_exception_failed', posthogError, { source: options.source })
  }
}

type CaptureEventOptions = {
  /** distinctId for the event. Falls back to context userId, then 'atlas-backend'. */
  distinctId?: string | null
  context?: Context
  properties?: ObservabilityProperties
}

/**
 * Capture a product/usage event. No-op when PostHog is unconfigured. Context
 * (when provided) contributes request_id / team_id / method / path so events
 * correlate with the originating HTTP request.
 */
export function capture(event: string, options: CaptureEventOptions = {}): void {
  try {
    const posthog = getClient()

    if (!posthog) return

    const requestId = contextValue(options.context, 'requestId')
    const userId = options.distinctId ?? contextValue(options.context, 'userId')
    const teamId = contextValue(options.context, 'teamId')

    const message = {
      event,
      distinctId: userId ?? 'atlas-backend',
      properties: {
        $process_person_profile: userId != null,
        ...(options.context
          ? {
              method: options.context.req.method,
              path: redactPath(options.context.req.path),
            }
          : {}),
        ...(requestId ? { request_id: requestId } : {}),
        ...(teamId ? { team_id: teamId } : {}),
        ...sanitizeProperties(options.properties),
      },
    }

    unlessUsageDataOff(userId, () => posthog.capture(message))
  } catch (posthogError) {
    logError('posthog.capture_event_failed', posthogError, { event })
  }
}

/**
 * Attach identifying properties (email, name, …) to a user's person profile.
 * Safe to call repeatedly; PostHog merges $set properties. No-op when
 * unconfigured.
 */
export function identify(distinctId: string, properties?: ObservabilityProperties): void {
  try {
    const posthog = getClient()

    if (!posthog || !distinctId) return
    const message = { distinctId, properties: sanitizeProperties(properties) }

    unlessUsageDataOff(distinctId, () => posthog.identify(message))
  } catch (posthogError) {
    logError('posthog.identify_failed', posthogError, { distinct_id: distinctId })
  }
}

/** Sets person properties that PostHog keeps from the first time they are set. */
export function setPersonOnce(distinctId: string, properties: ObservabilityProperties): void {
  try {
    const posthog = getClient()
    const message = { distinctId, properties: { $set_once: sanitizeProperties(properties) } }

    if (posthog) unlessUsageDataOff(distinctId, () => posthog.identify(message))
  } catch (posthogError) {
    logError('posthog.identify_failed', posthogError, { distinct_id: distinctId })
  }
}

export async function shutdownPostHog(timeoutMs = 2_000): Promise<void> {
  try {
    await client?.shutdown(timeoutMs)
  } catch (posthogError) {
    logError('posthog.shutdown_failed', posthogError)
  } finally {
    client = null
  }
}
