import { describe, expect, test } from 'bun:test'

import { compareOrder, placeBefore, POSITION_STEP } from './board-order-placement'

import type { OrderEntry } from './board-order-placement'

const board = (id: string, label: string, position?: number): OrderEntry => ({
  id,
  kind: 'board',
  label,
  ...(position === undefined ? {} : { position }),
})
const folder = (id: string, label: string, position?: number): OrderEntry => ({
  ...board(id, label, position),
  kind: 'folder',
})

function order(
  entries: OrderEntry[],
  placement: NonNullable<ReturnType<typeof placeBefore>>,
  id: string,
) {
  const assigned = new Map(placement.assign.map((entry) => [entry.id, entry.position]))

  return entries
    .map((entry) => ({
      ...entry,
      position: entry.id === id ? placement.position : (assigned.get(entry.id) ?? entry.position),
    }))
    .sort(compareOrder)
    .map((entry) => entry.id)
}

describe('team Board order', () => {
  test('unpositioned entries read as folders first, then by name', () => {
    const entries = [
      board('b1', 'beta'),
      folder('f1', 'Zeta'),
      board('b2', 'Alpha'),
      folder('f2', 'alpha'),
    ]

    expect([...entries].sort(compareOrder).map(({ id }) => id)).toEqual(['f2', 'f1', 'b2', 'b1'])
    expect([board('b9', 'x', 5), board('b1', 'a')].sort(compareOrder).map(({ id }) => id)).toEqual([
      'b9',
      'b1',
    ])
  })

  test('the first move keeps the legacy default order for everything else', () => {
    const entries = [
      folder('f1', 'Plans'),
      board('b1', 'Alpha'),
      board('b2', 'Beta'),
      board('b3', 'Gamma'),
    ]
    const placement = placeBefore(entries, 'b3', 'f1')

    expect(placement).not.toBeNull()
    if (!placement) return
    expect(placement.assign.map(({ id }) => id)).toEqual(['f1', 'b1', 'b2'])
    expect(order(entries, placement, 'b3')).toEqual(['b3', 'f1', 'b1', 'b2'])
  })

  test('once arranged, a move writes only the moved entry', () => {
    const entries = [board('a', 'A', 1024), board('b', 'B', 2048), board('c', 'C', 3072)]
    const middle = placeBefore(entries, 'c', 'b')
    const end = placeBefore(entries, 'a', null)

    expect(middle).toEqual({ position: 1536, assign: [] })
    expect(end).toEqual({ position: 3072 + POSITION_STEP, assign: [] })
  })

  test('a new entry without a position is appended after the arranged ones', () => {
    const entries = [board('a', 'A', 1024), board('b', 'B', 2048), board('new', 'Aardvark')]
    const placement = placeBefore(entries, 'a', null)

    expect(placement?.assign).toEqual([
      { id: 'new', kind: 'board', position: 2048 + POSITION_STEP },
    ])
    if (placement) expect(order(entries, placement, 'a')).toEqual(['b', 'new', 'a'])
  })

  test('positions split too finely are spread out again in their current order', () => {
    const entries = [board('a', 'A', 1), board('b', 'B', 1 + 1e-9), board('c', 'C', 3)]
    const placement = placeBefore(entries, 'c', 'b')

    expect(placement?.assign).toHaveLength(2)
    if (placement) expect(order(entries, placement, 'c')).toEqual(['a', 'c', 'b'])
  })

  test('an anchor outside the scope is reported as stale', () => {
    expect(placeBefore([board('a', 'A')], 'a', 'gone')).toBeNull()
  })
})
