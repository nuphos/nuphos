import { createHash } from 'node:crypto'

import { isSealedHandle, SEALED_PREFIX } from '@/lib/byos/connector-grants'
import { cloudConnectorSchema } from '@/lib/byos/connector-schemas'
import { withoutUrlSecrets } from '@/lib/byos/redact-url'
import { AppError } from '@/lib/errors'

import type { GrantScope } from '@/lib/byos/connector-grants'
import type { ConnectorKind } from '@/lib/byos/connector-kinds'

/** A manage_connector call: what to do to which connector, and with what. */
export type ConnectorChange = {
  action: 'create' | 'update' | 'delete'
  kind: ConnectorKind
  id?: string
  fields?: Record<string, unknown>
}

const CLOUD = new Set<ConnectorKind>([
  'aws',
  'gcp',
  'azure',
  'tencent',
  'aliyun',
  'volcengine',
  'huawei',
])

/** Kinds the app adds with a browser sign-in, an install or an enrolment: the tool only deletes them. */
const ADDED_IN_APP = new Set<ConnectorKind>([
  'onprem',
  'github',
  'gitlab',
  'linear',
  'jira',
  'asana',
  'sentry',
  'trello',
  'posthog',
  'plaud',
  'figma',
  'supabase',
  'vercel',
  'canva',
  'monid',
])

/**
 * Where each kind keeps a value that is a secret: only a sealed handle may go
 * there. A URL slot takes only a plain URL, with no user info, query or
 * fragment and never a handle, so the approval card shows the host a secret
 * goes to. Only the kinds the app can edit have `sensitive` fields: changing
 * one of a stored connector, like deleting one or creating one that spends a
 * handle or is shared, waits for an Admin's Approve on a card the server
 * writes. The other kinds are replaced with a delete and a create.
 */
const SLOTS: Partial<
  Record<ConnectorKind, { secrets: string[][]; urls?: string[][]; sensitive?: string[] }>
> = {
  'mcp-servers': {
    secrets: [['headers', '*', 'value']],
    urls: [['url']],
    sensitive: ['url', 'headers'],
  },
  betterstack: {
    secrets: [['uptimeApiToken'], ['telemetryApiToken'], ['prometheusWebhookUrl']],
    sensitive: ['uptimeApiToken', 'telemetryApiToken', 'prometheusWebhookUrl', 'share'],
  },
  'uptime-kuma': {
    secrets: [['password'], ['authToken']],
    urls: [['baseUrl']],
    sensitive: ['baseUrl', 'username', 'password', 'authToken', 'share'],
  },
  cloudflare: { secrets: [['apiKey']] },
  linode: { secrets: [['token']] },
  hetzner: { secrets: [['token']] },
  tailscale: { secrets: [['clientSecret']] },
  vanta: { secrets: [['clientSecret']] },
  secureframe: { secrets: [['apiKey'], ['apiSecret']] },
  resend: { secrets: [['apiKey']] },
  grafana: { secrets: [['saToken']], urls: [['grafanaUrl']] },
  sonarqube: { secrets: [['token']], urls: [['baseUrl']] },
  notion: { secrets: [['token']] },
  upstash: { secrets: [['apiKey']] },
  zeabur: { secrets: [['token']] },
}

/** The top-level fields that hold a secret in some kind. */
export const SECRET_KEYS = new Set(
  Object.values(SLOTS).flatMap(({ secrets }) => secrets.filter((path) => path.length === 1).flat()),
)

/** The fields this action may send, with every secret as a handle; throws with what to fix. */
export function checkedFields({
  action,
  kind,
  id,
  fields,
}: ConnectorChange): Record<string, unknown> | undefined {
  const fail = (message: string): never => {
    throw new AppError(400, 'invalid_request', message)
  }

  if (action === 'create' ? id !== undefined : id === undefined)
    fail(
      action === 'create'
        ? 'Omit `id` to create a connector.'
        : `Pass the connector's \`id\` to ${action} it.`,
    )
  if (action === 'delete')
    return fields === undefined ? undefined : fail('Omit `fields` to delete a connector.')
  if (ADDED_IN_APP.has(kind))
    fail(
      `A person adds a ${kind} connector in the Nuphos app, with a sign-in, install or enrolment there: ask with a request_user_decision \`integration\` card. This tool can only delete one.`,
    )
  if (action === 'update' && !SLOTS[kind]?.sensitive)
    fail(`A ${kind} connector can't be edited: delete it and create it again.`)
  if (!fields) return fail(`Pass \`fields\` to ${action} a connector.`)
  if (CLOUD.has(kind)) {
    const parsed = cloudConnectorSchema.safeParse({ ...fields, provider: kind })

    if (!parsed.success) return fail(parsed.error.issues.map((issue) => issue.message).join('; '))
    const { provider: _provider, ...configuration } = parsed.data

    return configuration
  }
  const slots = SLOTS[kind]
  const secrets = (slots?.secrets ?? []).flatMap((path) => refs(fields, path))
  const urls = (slots?.urls ?? []).flatMap((path) => refs(fields, path))

  for (const { holder, key } of secrets) {
    const value = holder[key]

    if (value !== null && value !== undefined && !isSealedHandle(value))
      fail(
        `Pass \`${key}\` as a sealed handle from a credential card with \`forConnector: true\`, never as the value.`,
      )
  }
  for (const { holder, key } of urls) {
    const value = holder[key]

    if (typeof value === 'string' && withoutUrlSecrets(value) !== value)
      fail(
        `\`${key}\` carries user info, a query or a fragment: pass the plain URL, and its credentials in the kind's secret fields as sealed handles.`,
      )
  }
  // A handle anywhere else would put a secret where the route stores it in the clear.
  const placed = secrets.filter(({ holder, key }) => isSealedHandle(holder[key])).length

  if (JSON.stringify(fields).split(SEALED_PREFIX).length - 1 !== placed)
    fail(`A sealed handle can only go where ${kind} keeps a secret.`)

  return fields
}

/** Each value at `path` in `value`, `*` standing for every item of an array. */
function refs(value: unknown, path: string[]): { holder: Record<string, unknown>; key: string }[] {
  const [head, ...rest] = path

  if (head === undefined || typeof value !== 'object' || value === null) return []
  if (head === '*') return Array.isArray(value) ? value.flatMap((item) => refs(item, rest)) : []
  if (Array.isArray(value)) return []
  const holder = value as Record<string, unknown>

  return rest.length ? refs(holder[head], rest) : head in holder ? [{ holder, key: head }] : []
}

export function needsApproval({ action, kind, fields }: ConnectorChange): boolean {
  if (action === 'delete') return true
  // A new connector is asked for when it sends a secret somewhere or is shared beyond its creator.
  if (action === 'create')
    return 'share' in (fields ?? {}) || JSON.stringify(fields ?? {}).includes(SEALED_PREFIX)
  const sensitive = SLOTS[kind]?.sensitive ?? []

  return Object.keys(fields ?? {}).some((key) => sensitive.includes(key))
}

/** The change an approval covers: these exact arguments, handles included. */
export function fingerprint({ action, kind, id, fields }: ConnectorChange): string {
  return createHash('sha256')
    .update(JSON.stringify(sorted({ action, kind, id: id ?? null, fields: fields ?? null })))
    .digest('hex')
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== 'object' || value === null) return value

  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, sorted(item)]),
  )
}

/** The fields with each handle replaced by its value, spent as it is read. */
export async function withSecrets(
  take: (scope: GrantScope, handle: string) => Promise<string | null>,
  scope: GrantScope,
  kind: ConnectorKind,
  fields: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const body = structuredClone(fields)
  const placed = (SLOTS[kind]?.secrets ?? [])
    .flatMap((path) => refs(body, path))
    .filter(({ holder, key }) => isSealedHandle(holder[key]))

  for (const { holder, key } of placed) {
    const value = await take(scope, holder[key] as string)

    if (value === null)
      throw new AppError(
        400,
        'sealed_secret_unavailable',
        `The handle for \`${key}\` is spent, expired or from another conversation: ask for the value again with a credential card.`,
      )
    holder[key] = value
  }

  return body
}

/** A result as the agent may read it: no secret field, and no URL's user info or query. */
export function redacted(value: unknown, key?: string): unknown {
  if (typeof value === 'string')
    return key && SECRET_KEYS.has(key) ? '[redacted]' : withoutUrlSecrets(value)
  if (Array.isArray(value)) return value.map((item) => redacted(item))
  if (typeof value !== 'object' || value === null) return value

  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redacted(v, k)]))
}
