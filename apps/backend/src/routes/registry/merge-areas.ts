import type { RouteArea } from './types'

type KeysOf<T extends readonly object[]> = T extends readonly [
  infer H,
  ...infer R extends readonly object[],
]
  ? keyof H | KeysOf<R>
  : never

type DuplicateIds<T extends readonly object[]> = T extends readonly [
  infer H,
  ...infer R extends readonly object[],
]
  ? (keyof H & KeysOf<R>) | DuplicateIds<R>
  : never

type Merged<T extends readonly object[]> = T extends readonly [
  infer H,
  ...infer R extends readonly object[],
]
  ? H & Merged<R>
  : unknown

type NoDuplicateIds<T extends readonly object[]> = [DuplicateIds<T>] extends [never]
  ? unknown
  : { duplicateRouteIds: DuplicateIds<T> }

/**
 * Merges per-area route or policy maps. An id defined in two areas fails to
 * type-check, and is also rejected at runtime for inputs the types cannot see.
 */
export function mergeAreas<const T extends readonly RouteArea[]>(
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
