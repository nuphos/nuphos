import type { Item } from './types'

export type PinBox = { key: string; left: number; top: number; width: number; height: number }

/** Three compact pins fit the default 248px sidebar after its inner padding. */
export function pinGridColumns(width: number): number {
  return Math.max(1, Math.min(3, Math.floor((width - 4) / 72)))
}

/** Reading order is left to right within each row, then down. */
export function pinBeforeAt(
  boxes: PinBox[],
  dragged: string,
  x: number,
  y: number,
): string | null | undefined {
  const inside = boxes.find(
    (box) =>
      x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height,
  )

  if (inside?.key === dragged) return undefined
  const others = boxes.filter((box) => box.key !== dragged)

  if (!others.length) return null
  const distance = (box: PinBox) =>
    ((x - box.left - box.width / 2) / box.width) ** 2 +
    ((y - box.top - box.height / 2) / box.height) ** 2
  const closest = others.reduce(
    (best, box) => (distance(box) < distance(best) ? box : best),
    others[0],
  )
  const before =
    y < closest.top || (y <= closest.top + closest.height && x < closest.left + closest.width / 2)
  const index = others.indexOf(closest) + (before ? 0 : 1)

  return others[index]?.key ?? null
}

export function previewPinOrder<T extends { key: string }>(
  pins: T[],
  dragged: T | undefined,
  before: string | null | undefined,
): T[] {
  if (!dragged) return pins
  if (before === undefined && pins.some((pin) => pin.key === dragged.key)) return pins
  const rest = pins.filter((pin) => pin.key !== dragged.key)
  const index = before ? rest.findIndex((pin) => pin.key === before) : -1

  rest.splice(index < 0 ? rest.length : index, 0, dragged)

  return rest
}

/** What a pin shows on its face: its newest message, an error mark, or nothing. */
export type PinFace = 'bubble' | 'mark' | undefined

// Room above a pin's face for its bubble, and the gap between pins.
export const LANE = 18
export const GAP = 4

/**
 * A pin without an error mark speaks instead of wearing a dot: the typing dots while
 * its chat types, as its row would, else its newest unread message unless it is the viewer's own.
 * A question is the Inbox's: it neither speaks here nor hides an unread message, so this reads
 * the chat's unread rather than its dot.
 */
export const bubbled = (bot?: Item) =>
  !bot?.trailing &&
  Boolean(bot?.typing === true || (bot?.unread && bot.preview && !bot.previewMine))

/**
 * The span an unread pin's bubble may use: how far it reaches before its own
 * cell, and how wide it is. A same-row neighbour with nothing on its face, or an
 * empty cell, lends its column; when a bubble sits beyond it too, the two share
 * it half and half. A grid narrower than the shelf is centred in it, and the bubble may
 * also use the `margin` left free on either side of it.
 */
export function bubbleSpan(
  faces: PinFace[],
  index: number,
  columns: number,
  cell: number,
  margin = 0,
): { before: number; width: number } {
  const lend = (dir: 1 | -1) => {
    const col = (index % columns) + dir

    if (col < 0 || col >= columns) return margin
    if (faces[index + dir]) return 0
    const beyond = col + dir >= 0 && col + dir < columns && faces[index + 2 * dir] === 'bubble'

    return beyond ? cell / 2 : cell + GAP
  }
  const before = lend(-1)

  return { before, width: before + cell + lend(1) }
}
