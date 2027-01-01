import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mergeDiagram } from './mergeDiagram.ts'

import type { Diagram, DiagramView } from '../schema'

const node = (id: string, x = 0) => ({ id, label: id, position: { x, y: 0 } })
const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target })
const diagram = (nodes: Diagram['nodes'], view: Partial<DiagramView> = {}): Diagram => ({
  id: 'd',
  teamId: 't',
  name: 'Example',
  nodes,
  views: [{ id: 'v', name: 'Structure', edges: [], ...view }],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
})

test('both sides’ changes are kept, field by field', () => {
  const base = diagram([node('a'), node('b')], { edges: [edge('a', 'b')] })
  const mine = diagram([{ ...node('a'), label: 'Renamed' }, node('b'), node('mine')], {
    edges: [edge('a', 'b'), edge('a', 'mine')],
    nodeStyles: { a: { color: 'red' } },
  })
  const theirs = diagram([node('a', 50), node('b'), node('theirs')], {
    edges: [edge('a', 'b'), edge('b', 'theirs')],
    nodeStyles: { b: { hidden: true } },
  })
  const merged = mergeDiagram(base, mine, theirs)

  assert.deepEqual(merged.nodes, [
    { ...node('a', 50), label: 'Renamed' },
    node('b'),
    node('theirs'),
    node('mine'),
  ])
  assert.deepEqual(
    merged.views[0].edges.map((e) => e.id),
    ['a-b', 'b-theirs', 'a-mine'],
  )
  assert.deepEqual(merged.views[0].nodeStyles, { a: { color: 'red' }, b: { hidden: true } })
})

test('a delete on either side stays deleted, and takes the edges to it', () => {
  const base = diagram([node('a'), node('b'), node('c')])
  const mine = diagram([node('a'), node('c')], { edges: [edge('a', 'c')] })
  const theirs = diagram([node('a'), node('b')])
  const merged = mergeDiagram(base, mine, theirs)

  assert.deepEqual(merged.nodes, [node('a')])
  assert.deepEqual(merged.views[0].edges, [])
})
