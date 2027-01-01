import type { Diagram, DiagramView } from '../schema'

// `===` first: a screen's HTML is long, and equal strings need no serialising.
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** `theirs` with the fields changed from `base` to `mine` laid over it. */
function mergeFields<T extends object>(base: T, mine: T, theirs: T): T {
  const changed = [...new Set([...Object.keys(base), ...Object.keys(mine)])]
    .map((key) => key as keyof T)
    .filter((key) => !same(base[key], mine[key]))

  return { ...theirs, ...Object.fromEntries(changed.map((key) => [key, mine[key]])) }
}

/** `step` without the items deleted between `from` and `to`. */
export function withoutDeleted<T extends { id: string }>(step: T[], from: T[], to: T[]): T[] {
  const kept = new Set(to.map((item) => item.id))
  const deleted = new Set(from.map((item) => item.id).filter((id) => !kept.has(id)))

  return step.filter((item) => !deleted.has(item.id))
}

/** Items matched by id: what was added, changed or deleted since `base` applies to `theirs`. */
export function mergeById<T extends { id: string }>(
  base: T[],
  mine: T[],
  theirs: T[],
  mergeItem: (base: T, mine: T, theirs: T) => T = mergeFields,
): T[] {
  const was = new Map(base.map((item) => [item.id, item]))
  const own = new Map(mine.map((item) => [item.id, item]))
  const there = new Set(theirs.map((item) => item.id))
  const kept = theirs.flatMap((item) => {
    const before = was.get(item.id)
    const local = own.get(item.id)

    if (!before) return [local ?? item]

    return local ? [mergeItem(before, local, item)] : []
  })
  // Added here, or changed here after they deleted it.
  const added = mine.filter((item) => !there.has(item.id) && !same(was.get(item.id), item))

  return [...kept, ...added]
}

function mergeView(base: DiagramView, mine: DiagramView, theirs: DiagramView): DiagramView {
  return {
    ...mergeFields(base, mine, theirs),
    edges: mergeById(base.edges, mine.edges, theirs.edges),
    nodeStyles: mergeFields(base.nodeStyles ?? {}, mine.nodeStyles ?? {}, theirs.nodeStyles ?? {}),
  }
}

/** Three-way merge, so neither side's work is lost. The same field changed on both keeps `mine`. */
export function mergeDiagram(base: Diagram, mine: Diagram, theirs: Diagram): Diagram {
  const nodes = mergeById(base.nodes, mine.nodes, theirs.nodes)
  const ids = new Set(nodes.map((node) => node.id))
  const views = mergeById(base.views, mine.views, theirs.views, mergeView)

  return {
    ...theirs,
    name: mine.name === base.name ? theirs.name : mine.name,
    nodes,
    // An edge drawn to a node the other side deleted goes with the node.
    views: views.map((view) => ({
      ...view,
      edges: view.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
    })),
  }
}
