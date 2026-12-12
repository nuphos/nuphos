// Composio trigger instances: one per Nuphos Trigger that wakes a Bot on a
// member's Gmail or Google Calendar event. Composio watches the member's own
// connected account and posts each event, for the whole project, to the one
// signed endpoint /webhooks/composio. https://docs.composio.dev/docs/triggers
import { createHmac, timingSafeEqual } from 'node:crypto'

import { config } from '@/config'
import { composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'

import type { GoogleProvider } from '@/lib/personal-credentials/google'

type ConfigField = { kind: 'string'; max: number } | { kind: 'integer'; min: number; max: number }

type EventSpec = {
  slug: string
  provider: Extract<GoogleProvider, 'gmail' | 'google-calendar'>
  /** What the Trigger may set on the Composio side, so routine events are never sent. */
  config: Record<string, ConfigField>
  /**
   * The only fields of an event a Bot is handed: ids it reads the content by, with its owner's
   * own credential. Nothing a misrouted event could leak (a subject, a sender, a body).
   */
  ids: string[]
  /**
   * Fields payload filters may test besides the ids, each read from the event. Tested, never
   * passed on. A field ending in `_email` is an address, compared in lower case.
   */
  filters: Record<string, (data: Record<string, unknown>) => unknown>
  /** How the Trigger reads where a schedule would be. */
  description: string
}

const text = (max: number): ConfigField => ({ kind: 'string', max })

/** The address in `Name <a@b>` or a bare address, lowercased; empty when there is none. */
export function emailAddress(value: unknown): string {
  if (typeof value !== 'string') return ''
  const open = value.lastIndexOf('<')
  const close = value.lastIndexOf('>')
  const address = open >= 0 && close > open ? value.slice(open + 1, close) : value.trim()

  return /^[^\s@]+@[^\s@]+$/u.test(address) ? address.toLowerCase() : ''
}

const strings = (entries: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(entries).filter((entry): entry is [string, string] => {
      const [, v] = entry

      return typeof v === 'string' && v.length > 0
    }),
  )

export const COMPOSIO_EVENTS = {
  'gmail.new_message': {
    slug: 'GMAIL_NEW_GMAIL_MESSAGE',
    provider: 'gmail',
    config: { query: text(500), labelIds: text(200) },
    ids: ['message_id', 'thread_id'],
    filters: { sender_email: (data) => emailAddress(data.sender) },
    description: 'When a new email arrives',
  },
  'google-calendar.event_starting_soon': {
    slug: 'GOOGLECALENDAR_EVENT_STARTING_SOON_TRIGGER',
    provider: 'google-calendar',
    config: {
      calendarId: text(200),
      minutesBeforeStart: { kind: 'integer', min: 1, max: 1440 },
    },
    ids: ['event_id', 'calendar_id'],
    filters: { organizer_email: (data) => emailAddress(data.organizer_email) },
    description: 'When a calendar event is about to start',
  },
  'google-calendar.event_created': {
    slug: 'GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_CREATED_TRIGGER',
    provider: 'google-calendar',
    config: { calendarId: text(200) },
    ids: ['event_id', 'calendar_id'],
    filters: { organizer_email: (data) => emailAddress(data.organizer_email) },
    description: 'When a calendar event is created',
  },
  'google-calendar.event_updated': {
    slug: 'GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_UPDATED_TRIGGER',
    provider: 'google-calendar',
    config: { calendarId: text(200) },
    ids: ['event_id', 'calendar_id'],
    filters: { change_type: (data) => data.change_type },
    description: 'When a calendar event changes',
  },
  'google-calendar.event_canceled': {
    slug: 'GOOGLECALENDAR_EVENT_CANCELED_DELETED_TRIGGER',
    provider: 'google-calendar',
    config: { calendarId: text(200) },
    ids: ['event_id'],
    filters: {},
    description: 'When a calendar event is canceled',
  },
} as const satisfies Record<string, EventSpec>

export type ComposioTriggerEvent = keyof typeof COMPOSIO_EVENTS
export type ComposioTriggerConfig = Record<string, string | number>

export const isComposioTriggerEvent = (value: unknown): value is ComposioTriggerEvent =>
  typeof value === 'string' && Object.hasOwn(COMPOSIO_EVENTS, value)

export const composioEventSpec = (event: ComposioTriggerEvent): EventSpec => COMPOSIO_EVENTS[event]

/** The paths a payload filter of the event may test: the payload handed on and its filters. */
export const composioFilterPaths = (event: ComposioTriggerEvent): string[] => {
  const spec = composioEventSpec(event)

  return ['event', ...spec.ids, ...Object.keys(spec.filters)]
}

/** Composio event Triggers need both the API key and the webhook subscription's secret. */
export const composioTriggersConfigured = () =>
  Boolean(config.byos.composio.apiKey && config.byos.composio.webhookSecret)

const invalidConfig = (message: string) => new AppError(400, 'invalid_composio_config', message)

/** The config as stored and sent to Composio, or a 400 naming the first thing wrong with it. */
export function parseComposioTriggerConfig(
  event: ComposioTriggerEvent,
  value: unknown,
): ComposioTriggerConfig {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value))
    throw invalidConfig('composio.config must be an object')
  const fields = composioEventSpec(event).config
  const parsed: ComposioTriggerConfig = {}

  for (const [key, raw] of Object.entries(value)) {
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined

    if (!field) throw invalidConfig(`"${key}" is not a setting of ${event}`)
    if (raw === undefined || raw === null || raw === '') continue
    if (field.kind === 'string') {
      if (typeof raw !== 'string' || raw.trim().length > field.max)
        throw invalidConfig(`"${key}" must be text of at most ${String(field.max)} characters`)
      if (raw.trim()) parsed[key] = raw.trim()
    } else {
      if (!Number.isInteger(raw) || (raw as number) < field.min || (raw as number) > field.max)
        throw invalidConfig(
          `"${key}" must be a whole number from ${String(field.min)} to ${String(field.max)}`,
        )
      parsed[key] = raw as number
    }
  }

  return parsed
}

/** What a Bot is handed for one event: the event name and its ids, nothing else. */
export function composioEventPayload(
  event: ComposioTriggerEvent,
  data: unknown,
): Record<string, string> & { event: ComposioTriggerEvent } {
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  const spec = composioEventSpec(event)

  return {
    event,
    ...strings(Object.fromEntries(spec.ids.map((key) => [key, record[key]]))),
  }
}

/** What payload filters test: the handed-on payload plus the event's filterable fields. */
export function composioFilterView(event: ComposioTriggerEvent, data: unknown) {
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>

  const { filters } = composioEventSpec(event)

  return {
    ...composioEventPayload(event, data),
    ...strings(
      Object.fromEntries(Object.entries(filters).map(([key, read]) => [key, read(record)])),
    ),
  }
}

/**
 * Creates or re-enables the member's trigger instance and returns its id. Pinned to the
 * connected account, so it can only ever watch that member's mailbox or calendar.
 */
export async function upsertComposioTrigger(args: {
  event: ComposioTriggerEvent
  connectedAccountId: string
  /** The Composio user the account was connected for; projects that enforce it refuse without. */
  userId: string
  config: ComposioTriggerConfig
}): Promise<string> {
  const res = await composioRequest<{ trigger_id?: string }>(
    'POST',
    `/trigger_instances/${encodeURIComponent(composioEventSpec(args.event).slug)}/upsert`,
    {
      connected_account_id: args.connectedAccountId,
      user_id: args.userId,
      trigger_config: args.config,
      toolkit_versions: 'latest',
    },
  )

  if (!res.trigger_id) {
    throw new AppError(502, 'composio_request_failed', 'Composio returned no trigger id')
  }

  return res.trigger_id
}

const upstreamStatus = (error: unknown) =>
  error instanceof AppError
    ? (error.details as { upstreamStatus?: number } | undefined)?.upstreamStatus
    : undefined

/**
 * Whether the connected account still works. An expired one keeps its id until its owner
 * reconnects, so a Trigger paused for the expiry must not be turned back on before that.
 */
export async function composioAccountActive(connectedAccountId: string): Promise<boolean> {
  const account = await composioRequest<{ status?: string }>(
    'GET',
    `/connected_accounts/${encodeURIComponent(connectedAccountId)}`,
  )

  return account.status === 'ACTIVE'
}

/** Deletes the instance for good; a missing one is already gone. */
export async function deleteComposioTrigger(triggerInstanceId: string): Promise<void> {
  try {
    await composioRequest(
      'DELETE',
      `/trigger_instances/manage/${encodeURIComponent(triggerInstanceId)}`,
    )
  } catch (error) {
    if (upstreamStatus(error) !== 404) throw error
  }
}

/** How old a delivery may be: Composio's SDK refuses the same. */
const COMPOSIO_SIGNATURE_TOLERANCE_SECONDS = 300

/**
 * Whether a delivery was signed with the project's secret: HMAC-SHA256 over
 * `{webhook-id}.{webhook-timestamp}.{body}`, base64, sent as `v1,<signature>`
 * (several may be space-separated while a secret rotates). A `whsec_` secret
 * is also tried base64-decoded, as the Standard Webhooks libraries use it.
 */
export function verifyComposioSignature(args: {
  secret: string
  id: string
  timestamp: string
  signature: string
  body: string
  now?: number
}): 'ok' | 'invalid' | 'stale' {
  const { secret, id, timestamp, signature, body } = args

  if (!secret || !id || !timestamp || !signature) return 'invalid'
  if (!/^\d{1,12}$/u.test(timestamp)) return 'invalid'
  const nowSeconds = Math.floor((args.now ?? Date.now()) / 1000)

  if (Math.abs(nowSeconds - Number(timestamp)) > COMPOSIO_SIGNATURE_TOLERANCE_SECONDS)
    return 'stale'
  const keys: Buffer[] = [Buffer.from(secret, 'utf8')]

  if (secret.startsWith('whsec_')) keys.push(Buffer.from(secret.slice(6), 'base64'))
  const signed = `${id}.${timestamp}.${body}`
  const expected = keys.map((key) => createHmac('sha256', key).update(signed).digest())
  const provided = signature
    .split(' ')
    .map((part) => (part.includes(',') ? part.slice(part.indexOf(',') + 1) : part))
    .map((value) => Buffer.from(value, 'base64'))

  return provided.some((got) =>
    expected.some((want) => got.length === want.length && timingSafeEqual(got, want)),
  )
    ? 'ok'
    : 'invalid'
}
