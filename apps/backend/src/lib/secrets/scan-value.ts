import { isEnvelope } from '@/lib/identity/encryption'

import { redactTokenShapesSync } from './scan'

function mapStrings(value: unknown, sealed: boolean): unknown {
  if (typeof value === 'string')
    return sealed && isEnvelope(value) ? value : redactTokenShapesSync(value)
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, sealed))
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, mapStrings(inner, sealed)]),
  )
}

/**
 * `redactTokenShapesSync` for every string in a JSON value, such as a tool call or a runtime
 * snapshot: an agent may print a key by mistake on a command line or in terminal output.
 * Returns the same object when there is none. In an end-to-end encrypted team (`sealed`), a
 * string that is nothing but ciphertext is kept as it is: rewriting it would destroy it.
 */
export function redactTokenShapesIn<T extends object>(value: T, sealed = false): T {
  const json = JSON.stringify(value)

  return redactTokenShapesSync(json) === json ? value : (mapStrings(value, sealed) as T)
}
