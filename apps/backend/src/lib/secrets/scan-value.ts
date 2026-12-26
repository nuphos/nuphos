import { redactTokenShapesSync } from './scan'

// An AWS secret has no shape of its own, so its field is read together with its name.
const AWS_SECRET_FIELD =
  /^(?:aws_secret_access_key|secretaccesskey|aws_session_token|sessiontoken)$/i
const isAwsSecret = (name: string, value: unknown): value is string =>
  typeof value === 'string' && AWS_SECRET_FIELD.test(name)

function mapStrings(value: unknown): unknown {
  if (typeof value === 'string') return redactTokenShapesSync(value)
  if (Array.isArray(value)) return value.map(mapStrings)
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      isAwsSecret(key, inner)
        ? redactTokenShapesSync(`${key}=${inner}`).slice(key.length + 1)
        : mapStrings(inner),
    ]),
  )
}

const stringsIn = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]

  return value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, inner]) =>
        isAwsSecret(key, inner) ? [`${key}=${inner}`] : stringsIn(inner),
      )
    : []
}

/**
 * `redactTokenShapesSync` for every string in a JSON value, such as a tool call or a runtime
 * snapshot: an agent may print a key by mistake on a command line or in terminal output.
 * Returns the same object when there is none.
 */
export function redactTokenShapesIn<T extends object>(value: T): T {
  // One scan over the strings as they read, not as JSON encodes them: scanning each alone is slow.
  const text = stringsIn(value).join('\n')

  return redactTokenShapesSync(text) === text ? value : (mapStrings(value) as T)
}
