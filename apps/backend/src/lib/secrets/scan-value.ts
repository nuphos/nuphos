// Like scan-sync.ts, this needs no package: the desktop app redacts with it what it seals.

import { SEALED_TEXT } from '../identity/encryption.ts'

import { redactTokenShapesSync } from './scan-sync.ts'

// An AWS secret has no shape of its own, so its field is read together with its name, spelled
// with or without `aws`, underscores or dashes.
const AWS_SECRET_FIELD = /^(?:aws[-_]?)?(secret[-_]?access[-_]?key|session[-_]?token)$/i
const nameBefore = (field = '') => {
  const name = AWS_SECRET_FIELD.exec(field)?.[1]

  return name ? `${name.replace(/[-_]/g, '')}=` : ''
}

// A field may be named by its key, or by the `name` or `key` beside its `value`.
const secretField = (object: Record<string, unknown>, key: string) => {
  const name = /^value$/i.test(key) ? (object.name ?? object.Name ?? object.key ?? object.Key) : key

  return typeof name === 'string' && AWS_SECRET_FIELD.test(name) ? name : undefined
}

/**
 * `value` with every string in it, property names included, replaced by `change` of it and of the
 * secret field that holds it, however far above.
 */
export function mapStrings(
  value: unknown,
  change: (text: string, field?: string) => string,
  field?: string,
): unknown {
  if (typeof value === 'string') return change(value, field)
  if (Array.isArray(value)) return value.map((inner) => mapStrings(inner, change, field))
  if (!value || typeof value !== 'object') return value

  const object = value as Record<string, unknown>

  return Object.fromEntries(
    Object.entries(object).map(([key, inner]) => [
      change(key),
      mapStrings(inner, change, secretField(object, key) ?? field),
    ]),
  )
}

/**
 * `redactTokenShapesSync` for every string in a JSON value, such as a tool call or a runtime
 * snapshot: an agent may print a key by mistake on a command line or in terminal output.
 * Returns the same object when there is none. In an end-to-end encrypted team (`sealed`), a
 * string that is nothing but ciphertext is kept as it is: rewriting it would destroy it.
 */
export function redactTokenShapesIn<T extends object>(value: T, sealed = false): T {
  // One scan over the strings as they read, not as JSON encodes them: scanning each alone is slow.
  const strings: string[] = []

  mapStrings(value, (inner, field) => {
    strings.push(nameBefore(field) + inner)

    return inner
  })
  const text = strings.join('\n')

  if (redactTokenShapesSync(text) === text) return value

  return mapStrings(value, (inner, field) => {
    if (sealed && SEALED_TEXT.test(inner)) return inner
    const name = nameBefore(field)

    return redactTokenShapesSync(name + inner).slice(name.length)
  }) as T
}
