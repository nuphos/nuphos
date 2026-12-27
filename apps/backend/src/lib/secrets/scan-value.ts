import { isEnvelope } from '@/lib/identity/encryption'

import { redactTokenShapesSync } from './scan'

// An AWS secret has no shape of its own, so its field is read together with its name.
const AWS_SECRET_FIELD =
  /^(?:aws_secret_access_key|secretaccesskey|aws_session_token|sessiontoken)$/i
const isAwsSecret = (name: string, value: unknown): value is string =>
  typeof value === 'string' && AWS_SECRET_FIELD.test(name)

function mapStrings(value: unknown, sealed: boolean): unknown {
  if (typeof value === 'string')
    return sealed && isEnvelope(value) ? value : redactTokenShapesSync(value)
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, sealed))
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      mapStrings(key, sealed) as string,
      // Ciphertext is left to the string branch, which keeps it.
      isAwsSecret(key, inner) && !(sealed && isEnvelope(inner))
        ? redactTokenShapesSync(`${key}=${inner}`).slice(key.length + 1)
        : mapStrings(inner, sealed),
    ]),
  )
}

const stringsIn = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]

  return value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, inner]) =>
        isAwsSecret(key, inner) ? [`${key}=${inner}`] : [key, ...stringsIn(inner)],
      )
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
