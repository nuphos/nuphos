import { SEALED_TEXT } from '@/lib/identity/encryption'

import { redactTokenShapesSync } from './scan'

// An AWS secret has no shape of its own, so its field is read together with its name.
const AWS_SECRET_FIELD =
  /^(?:aws_secret_access_key|secretaccesskey|aws_session_token|sessiontoken)$/i
const nameBefore = (field = '') => (AWS_SECRET_FIELD.test(field) ? `${field}=` : '')

/**
 * `value` with every string in it, property names included, replaced by `change` of it and of the
 * field that holds it.
 */
export function mapStrings(
  value: unknown,
  change: (text: string, field?: string) => string,
  field?: string,
): unknown {
  if (typeof value === 'string') return change(value, field)
  // The items of a list are read with the name of the field that holds it.
  if (Array.isArray(value)) return value.map((inner) => mapStrings(inner, change, field))
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [change(key), mapStrings(inner, change, key)]),
  )
}

const stringsIn = (value: unknown, field?: string): string[] => {
  if (typeof value === 'string') return [nameBefore(field) + value]
  if (Array.isArray(value)) return value.flatMap((item) => stringsIn(item, field))

  return value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, inner]) => [key, ...stringsIn(inner, key)])
    : []
}

/**
 * `redactTokenShapesSync` for every string in a JSON value, such as a tool call or a runtime
 * snapshot: an agent may print a key by mistake on a command line or in terminal output.
 * Returns the same object when there is none. In an end-to-end encrypted team (`sealed`), a
 * string that is nothing but ciphertext is kept as it is: rewriting it would destroy it.
 */
export function redactTokenShapesIn<T extends object>(value: T, sealed = false): T {
  // One scan over the strings as they read, not as JSON encodes them: scanning each alone is slow.
  const text = stringsIn(value).join('\n')

  if (redactTokenShapesSync(text) === text) return value

  return mapStrings(value, (inner, field) => {
    if (sealed && SEALED_TEXT.test(inner)) return inner
    const name = nameBefore(field)

    return redactTokenShapesSync(name + inner).slice(name.length)
  }) as T
}
