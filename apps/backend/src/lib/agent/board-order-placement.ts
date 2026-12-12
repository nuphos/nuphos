/**
 * The shared order of a team's Boards sidebar, as plain data.
 *
 * A scope is either the top level, where folders and boards in no folder share
 * one list, or the inside of one folder. Every entry may carry a `position`;
 * the list reads by position, and entries without one (created before ordering
 * existed, or never moved) follow in the default order: folders before boards,
 * then by name, then by id. That is the order a client shows before anyone has
 * dragged anything, so the first move keeps everything else where it was.
 */

export type OrderEntry = {
  id: string
  kind: 'folder' | 'board'
  label: string
  position?: number
}

export type Placement = {
  /** The moved entry's new position. */
  position: number
  /** Other entries in the scope that need a position written first. */
  assign: { id: string; kind: OrderEntry['kind']; position: number }[]
}

export const POSITION_STEP = 1024
const MIN_GAP = 1e-6
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

export function compareOrder(a: OrderEntry, b: OrderEntry): number {
  const aPlaced = a.position !== undefined
  const bPlaced = b.position !== undefined

  if (aPlaced && bPlaced && a.position !== b.position) return (a.position ?? 0) - (b.position ?? 0)
  if (aPlaced !== bPlaced) return aPlaced ? -1 : 1
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1

  return collator.compare(a.label, b.label) || a.id.localeCompare(b.id, 'en')
}

/** Positions for every entry, keeping the ones already set and appending the rest in order. */
function withPositions(entries: OrderEntry[]): {
  positions: number[]
  assign: Placement['assign']
} {
  const assign: Placement['assign'] = []
  let last = 0
  const positions = entries.map((entry) => {
    if (entry.position !== undefined) {
      last = Math.max(last, entry.position)

      return entry.position
    }
    last += POSITION_STEP
    assign.push({ id: entry.id, kind: entry.kind, position: last })

    return last
  })

  return { positions, assign }
}

/**
 * Where `movingId` lands when placed before `beforeId` (or at the end when it
 * is null). Only the moved entry changes, except the first time a scope is
 * arranged or after positions have been split too finely: then the others
 * are given evenly spaced positions in their current order. Returns null when
 * the anchor is not in this scope, which the caller reports as a stale order.
 */
export function placeBefore(
  scope: readonly OrderEntry[],
  movingId: string,
  beforeId: string | null,
): Placement | null {
  const rest = scope.filter(({ id }) => id !== movingId).sort(compareOrder)
  const index = beforeId === null ? rest.length : rest.findIndex(({ id }) => id === beforeId)

  if (index < 0) return null
  const { positions, assign } = withPositions(rest)
  const first = positions[0] ?? POSITION_STEP
  const lower = index > 0 ? (positions[index - 1] ?? 0) : first - 2 * POSITION_STEP
  const upper = index < rest.length ? (positions[index] ?? 0) : lower + 2 * POSITION_STEP
  const position = (lower + upper) / 2

  if (upper - lower >= MIN_GAP && position > lower && position < upper) {
    return { position, assign }
  }

  return {
    position: (index + 1) * POSITION_STEP,
    assign: rest.map((entry, i) => ({
      id: entry.id,
      kind: entry.kind,
      position: (i < index ? i + 1 : i + 2) * POSITION_STEP,
    })),
  }
}
