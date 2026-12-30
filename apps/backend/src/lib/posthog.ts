import { PostHog } from 'posthog-node'

import { config } from '@/config'
import { logError, sanitizeProperties } from '@/lib/observability'
import { redactSecretsSync } from '@/lib/secrets/scan'
import { redactPath } from '@/otel/url'

import type { ObservabilityProperties } from '@/lib/observability'
import type { Context } from 'hono'
import type { EventMessage } from 'posthog-node'

type CaptureExceptionOptions = {
  source: string
  distinctId?: string | null
  context?: Context
  properties?: ObservabilityProperties
}

let client: PostHog | null | undefined

/**
 * posthog-node reads the file each frame names and attaches the lines around
 * it. Only the frames themselves are to be sent.
 */
function withoutSourceLines(event: EventMessage | null): EventMessage | null {
  for (const exception of event?.properties?.$exception_list ?? []) {
    for (const frame of exception.stacktrace?.frames ?? []) {
      delete frame.context_line
      delete frame.pre_context
      delete frame.post_context
    }
  }

  return event
}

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
      before_send: withoutSourceLines,
    })
  }

  return client
}

export const isPostHogConfigured = (): boolean => Boolean(config.posthog.apiKey)

function contextValue(context: Context | undefined, key: string): string | undefined {
  if (!context) return undefined
  const value = (context as Context & { get(name: string): unknown }).get(key)

  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const MAX_CAUSE_DEPTH = 5
const NO_MESSAGE = 'Message not reported'
const STACK_FRAME = /^\s+at .*(?::\d+:\d+\)?|\((?:native|<anonymous>)\))$/

/**
 * What Error Tracking gets of a thrown value: its type, its stack frames and
 * the same for its causes. Messages and values stay in the server logs, since
 * they quote whatever the server was handling when it failed.
 */
export function reportedException(error: unknown, depth = 0): Error {
  if (!(error instanceof Error)) return new Error('Non-Error value thrown')

  const copy = new Error(NO_MESSAGE)
  const stack = typeof error.stack === 'string' ? error.stack : ''
  // Where the header ends. A message changed after the stack was read is not in
  // it, and then no line can be told apart from the old message.
  const header = error.message || `${error.name}\n`
  const headerAt = stack.indexOf(header)
  const afterHeader = headerAt === -1 ? '' : stack.slice(headerAt + header.length)

  copy.name = error.name
  const frames = afterHeader.split('\n').filter((line) => STACK_FRAME.test(line))

  copy.stack = redactSecretsSync([error.name, ...frames].join('\n'))
  if (error.cause != null && depth < MAX_CAUSE_DEPTH) {
    copy.cause = reportedException(error.cause, depth + 1)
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

    posthog.captureException(reportedException(error), userId ?? 'atlas-backend', {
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

    posthog.capture({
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
    })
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
    posthog.identify({
      distinctId,
      properties: sanitizeProperties(properties),
    })
  } catch (posthogError) {
    logError('posthog.identify_failed', posthogError, { distinct_id: distinctId })
  }
}

/** Sets person properties that PostHog keeps from the first time they are set. */
export function setPersonOnce(distinctId: string, properties: ObservabilityProperties): void {
  try {
    getClient()?.identify({
      distinctId,
      properties: { $set_once: sanitizeProperties(properties) },
    })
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
