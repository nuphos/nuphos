import type { RouteIdFormat } from './route-ids'

type IdMap = Readonly<Record<RouteIdFormat, unknown>>

type KeyOfAny<U> = U extends unknown ? keyof U : never

type OtherKeys<T extends readonly IdMap[], I> = KeyOfAny<
  { [J in keyof T]: J extends I ? never : T[J] }[number]
>

/* Mapped over the tuple, not recursive, so it stays shallow for many areas. */
type DuplicateIds<T extends readonly IdMap[]> = {
  [I in keyof T]: keyof T[I] & OtherKeys<T, I>
}[number]

type Merged<T extends readonly IdMap[]> = (
  T[number] extends infer U ? (U extends unknown ? (area: U) => void : never) : never
) extends (area: infer M) => void
  ? M
  : never

type NoDuplicateIds<T extends readonly IdMap[]> = [DuplicateIds<T>] extends [never]
  ? unknown
  : { duplicateRouteIds: DuplicateIds<T> }

/**
 * Merges per-area route or policy maps. An id defined in two areas fails to
 * type-check, and is also rejected at runtime for inputs the types cannot see.
 */
export function mergeAreas<const T extends readonly IdMap[]>(
  ...areas: T & NoDuplicateIds<T>
): Merged<T> {
  const merged: Record<string, unknown> = {}
  const duplicates = new Set<string>()

  for (const area of areas) {
    for (const [id, value] of Object.entries(area)) {
      if (Object.hasOwn(merged, id)) duplicates.add(id)
      merged[id] = value
    }
  }
  if (duplicates.size > 0) {
    throw new Error(
      `Duplicate route ids: ${[...duplicates].sort((a, b) => a.localeCompare(b)).join(', ')}`,
    )
  }

  return merged as Merged<T>
}
