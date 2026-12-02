import { composioFilterPaths, isComposioTriggerEvent } from '@/lib/composio-triggers'
import { AppError } from '@/lib/errors'

import type { TriggerType } from './trigger-db'

/** A webhook fires only when every rule holds. Strings only, exact match, no expressions. */
export type PayloadFilter = { path: string; in?: string[]; notIn?: string[] }

const PATH = /^[\w-]{1,64}(\.[\w-]{1,64}){0,7}$/
const MAX_RULES = 10
const MAX_VALUES = 50

const invalid = (message: string) => new AppError(400, 'invalid_payload_filters', message)
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= MAX_VALUES &&
  v.every((s) => typeof s === 'string' && s.length > 0 && s.length <= 200)

/**
 * Returns the rules as stored, or throws a 400 for anything that is not a plain allow/deny list.
 * An email or calendar Trigger's event has a known shape, so a rule on a path it does not have,
 * which could only drop every event, is refused, and an address is matched in lower case.
 */
export function parsePayloadFilters(
  triggerType: TriggerType,
  value: unknown,
  composioEvent?: unknown,
): PayloadFilter[] {
  if (triggerType === 'cron')
    throw invalid('payloadFilters is only valid for webhook and composio triggers')
  if (!Array.isArray(value) || value.length > MAX_RULES) {
    throw invalid(`payloadFilters must be a list of at most ${String(MAX_RULES)} rules`)
  }
  const paths =
    triggerType === 'composio' && isComposioTriggerEvent(composioEvent)
      ? composioFilterPaths(composioEvent)
      : null

  return value.map((raw: unknown) => {
    const rule = (raw ?? {}) as Record<string, unknown>
    const extra = Object.keys(rule).filter((k) => !['path', 'in', 'notIn'].includes(k))

    if (typeof rule.path !== 'string' || !PATH.test(rule.path) || extra.length > 0) {
      throw invalid('Each rule needs a dot path and only `in` and `notIn`')
    }
    if (rule.in === undefined && rule.notIn === undefined) {
      throw invalid(`Rule "${rule.path}" needs \`in\` or \`notIn\``)
    }
    for (const key of ['in', 'notIn'] as const) {
      if (rule[key] !== undefined && !strings(rule[key])) {
        throw invalid(`\`${key}\` must be a list of 1 to ${String(MAX_VALUES)} non-empty strings`)
      }
    }

    const path = rule.path

    if (paths && !paths.includes(path)) {
      throw invalid(`Rule "${path}" tests nothing this event has; use one of ${paths.join(', ')}`)
    }
    const norm = (values: unknown) =>
      triggerType === 'composio' && path.endsWith('_email')
        ? (values as string[]).map((v) => v.trim().toLowerCase())
        : (values as string[])

    return {
      path,
      ...(rule.in ? { in: norm(rule.in) } : {}),
      ...(rule.notIn ? { notIn: norm(rule.notIn) } : {}),
    }
  })
}

const valueAt = (payload: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (at, key) =>
        typeof at === 'object' && at !== null && Object.hasOwn(at, key)
          ? (at as Record<string, unknown>)[key]
          : undefined,
      payload,
    )

/** A missing or non-string value never matches `in` and always passes `notIn`. */
export function matchesPayloadFilters(payload: unknown, filters: PayloadFilter[] = []): boolean {
  return filters.every((rule) => {
    const found = valueAt(payload, rule.path)
    const text = typeof found === 'string' ? found : undefined

    return (
      (!rule.in || (text !== undefined && rule.in.includes(text))) &&
      (!rule.notIn || text === undefined || !rule.notIn.includes(text))
    )
  })
}
