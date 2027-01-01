/** Largest team restriction a connection may request. */
export const MAX_TEAM_IDS = 100

/**
 * Team ids from a comma/space separated value or repeated form/query fields:
 * trimmed, non-empty, deduplicated, in first-seen order.
 */
export function normalizeTeamIds(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]
  const ids = items
    .filter((value): value is string => typeof value === 'string')
    .flatMap((value) => value.split(/[,\s]+/u))
    .map((value) => value.trim())
    .filter(Boolean)

  return [...new Set(ids)]
}
