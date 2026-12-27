import { isEnvelope } from '@/lib/identity/encryption'

import { redactTokenShapesSync } from './scan'

// An AWS secret has no shape of its own, so its field is read together with its name.
const AWS_SECRET_FIELD =
  /^(?:aws_secret_access_key|secretaccesskey|aws_session_token|sessiontoken)$/i
const nameBefore = (field: string) => (AWS_SECRET_FIELD.test(field) ? `${field}=` : '')

// The items of a list are read with the name of the field that holds it.
function mapStrings(value: unknown, sealed: boolean, field = ''): unknown {
  if (typeof value === 'string') {
    // Ciphertext is kept as it is.
    if (sealed && isEnvelope(value)) return value
    const name = nameBefore(field)

    return redactTokenShapesSync(name + value).slice(name.length)
  }
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, sealed, field))
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, mapStrings(inner, sealed, key)]),
  )
}

const stringsIn = (value: unknown, field = ''): string[] => {
  if (typeof value === 'string') return [nameBefore(field) + value]
  if (Array.isArray(value)) return value.flatMap((item) => stringsIn(item, field))

  return value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, inner]) => stringsIn(inner, key))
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

  return redactTokenShapesSync(text) === text ? value : (mapStrings(value, sealed) as T)
}
