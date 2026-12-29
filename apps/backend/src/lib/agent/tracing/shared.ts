import { inspect } from 'node:util'

import { config } from '@/config'
import { trimUnderscores } from '@/lib/agent/text-scan'
import { sanitizeProperties } from '@/lib/observability'
import { redactSecretsSync } from '@/lib/secrets/scan'
import { getTracer } from '@/otel/api'

import type { Attributes, Context as OtelContext } from '@opentelemetry/api'

export const otelEnabled = config.otel.enabled && config.otel.traces.enabled

// Lightweight span surface so callers do not have to know which tracing sinks
// are enabled. The implementation can write MongoDB, OTel, or both.
export type SpanLike = {
  export: () => Promise<string>
  end: () => number
  log: (event: {
    input?: unknown
    output?: unknown
    metadata?: Record<string, unknown>
    metrics?: Record<string, number>
    error?: unknown
  }) => void
  /**
   * A named point-in-time event on the OTel span. `log()` also reaches Tempo,
   * but every call lands under the same `agent.span.log` name with the real
   * event buried in an attribute — you cannot filter a trace by it. This keeps
   * the lifecycle event's own name, which is the difference between "find every
   * turn that hit the stall watchdog" being a query and being a grep.
   */
  event: (name: string, attrs?: Record<string, unknown>) => void
}

export const agentTracer = getTracer('agent')
const exportedOtelParents = new Map<string, { context: OtelContext; createdAt: number }>()
const EXPORTED_OTEL_PARENT_MAX = 5_000
const EXPORTED_OTEL_PARENT_TTL_MS = 60 * 60 * 1000

export type SpanType = 'llm' | 'score' | 'function' | 'eval' | 'task' | 'tool' | 'review'

function pruneExportedOtelParents(now = Date.now()) {
  if (exportedOtelParents.size <= EXPORTED_OTEL_PARENT_MAX) return
  for (const [key, value] of exportedOtelParents) {
    if (now - value.createdAt > EXPORTED_OTEL_PARENT_TTL_MS) exportedOtelParents.delete(key)
  }
  while (exportedOtelParents.size > EXPORTED_OTEL_PARENT_MAX) {
    const oldest = exportedOtelParents.keys().next().value

    if (!oldest) break
    exportedOtelParents.delete(oldest)
  }
}

export function rememberOtelParent(exported: string, parentContext: OtelContext | undefined) {
  if (!exported || !parentContext) return
  pruneExportedOtelParents()
  exportedOtelParents.set(exported, { context: parentContext, createdAt: Date.now() })
}

export function lookupOtelParent(exported: string | undefined): OtelContext | undefined {
  if (!exported) return undefined
  const found = exportedOtelParents.get(exported)

  if (!found) return undefined
  if (Date.now() - found.createdAt > EXPORTED_OTEL_PARENT_TTL_MS) {
    exportedOtelParents.delete(exported)

    return undefined
  }

  return found.context
}

// A home directory, with either slash, also JSON-escaped, and the user name under it. A name with
// spaces counts when a separator follows it.
const HOME = /(?:\/(?:Users|home)|:[\\/]+Users)[\\/]+/
const USER = /(?:[\w.-]{1,64}(?: [\w.-]{1,64}){1,2}(?=[\\/])|[^\\/\s"':,;)]+)/
const HOME_USER = new RegExp(`(${HOME.source})${USER.source}`, 'g')
const EMAIL = /(?<![\w.+-])[\w.+-]{1,64}@[\w.-]{1,253}\.[A-Za-z]{2,24}/g

/** Without the addresses and user names a trace has no use for. Secrets are masked by the caller. */
function withoutPersonal(text: string): string {
  return text.replace(HOME_USER, '$1[user]').replace(EMAIL, '[email]')
}

function attrKey(key: string): string {
  const collapsed = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9_.-]+/g, '_')

  return trimUnderscores(collapsed).toLowerCase()
}

export function prefixedAttrs(
  prefix: string,
  values: Record<string, unknown> | undefined,
): Attributes {
  const sanitized = sanitizeProperties(values, withoutPersonal)
  const out: Attributes = {}

  for (const [key, value] of Object.entries(sanitized)) {
    if (value === null) continue
    const text = Array.isArray(value) ? JSON.stringify(value) : value

    out[`${prefix}${attrKey(key)}`] =
      typeof text === 'string' ? (truncateText(withoutPersonal(text), 1_000) as string) : text
  }

  return out
}

// Masked before it is cut: half of a value no longer matches its shape.
function previewAttrs(prefix: string, text: string): Attributes {
  const shown = withoutPersonal(redactSecretsSync(text))

  return {
    [`${prefix}.size`]: text.length,
    [`${prefix}.preview`]: truncateText(shown, 2_000) as string,
  }
}

export function payloadAttrs(prefix: string, value: unknown): Attributes {
  if (value === undefined) return {}
  if (typeof value === 'string') return previewAttrs(prefix, value)
  try {
    return previewAttrs(prefix, JSON.stringify(value))
  } catch {
    return previewAttrs(prefix, inspect(value, { depth: 3 }))
  }
}

export function errorForOtel(error: unknown): Error {
  const safe = safeError(error)
  const err = new Error(withoutPersonal(redactSecretsSync(safe.message)))

  err.name = withoutPersonal(redactSecretsSync(safe.name ?? 'Error'))
  if (safe.stack) err.stack = withoutPersonal(redactSecretsSync(safe.stack))
  // The SDK takes an exception's type from its code, such as ECONNREFUSED.
  const code = (error as { code?: unknown } | null | undefined)?.code

  if (typeof code === 'string' || typeof code === 'number') {
    Object.assign(err, { code: withoutPersonal(redactSecretsSync(String(code))) })
  }

  return err
}

// A library can hand over an Error whose fields are not strings.
function asText(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value

  return value === undefined || value === null ? fallback : inspect(value, { depth: 3 })
}

export function safeError(error: unknown) {
  if (error instanceof Error) {
    const { name, message, stack } = error as { name: unknown; message: unknown; stack: unknown }

    return {
      name: asText(name, 'Error'),
      message: asText(message, ''),
      stack: typeof stack === 'string' ? stack : undefined,
    }
  }

  return { message: String(error) }
}

export function truncateText(value: unknown, maxLength = 4000): unknown {
  if (typeof value !== 'string') return value

  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value
}
