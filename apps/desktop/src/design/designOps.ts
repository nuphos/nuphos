// The desktop's copy of the backend's op reducer, so a merge can replay local
// edits onto a newer remote document without a round trip. Unlike the server,
// an op that no longer applies (its page is gone) is skipped, not an error.
import { mergeById } from '../architecture/canvas/mergeDiagram.ts'

import type { Design, DesignLink, DesignObject, DesignOp, DesignPage } from './schema'

type Doc = Pick<Design, 'name' | 'pages'>

function overlay<T extends object>(item: T, next: T, fields: string[] | undefined): T {
  if (!fields || ('type' in item && 'type' in next && item.type !== next.type)) return next

  return { ...item, ...Object.fromEntries(fields.map((key) => [key, next[key as keyof T]])) }
}

function upsert<T extends { id: string }>(
  current: T[],
  incoming: T[],
  changed: Record<string, string[]> = {},
): T[] {
  const byId = new Map(incoming.map((item) => [item.id, item]))
  const kept = current.map((item) => {
    const next = byId.get(item.id)

    if (!next) return item

    return overlay(item, next, Object.hasOwn(changed, item.id) ? changed[item.id] : undefined)
  })
  const seen = new Set(current.map((item) => item.id))

  return [...kept, ...incoming.filter((item) => !seen.has(item.id))]
}

function validLinks(objects: DesignObject[], links: DesignLink[]): DesignLink[] {
  const frames = new Set(objects.filter((o) => o.type === 'frame').map((o) => o.id))

  return links.filter((l) => frames.has(l.source) && frames.has(l.target))
}

function withPage(doc: Doc, pageId: string, fn: (page: DesignPage) => DesignPage): Doc {
  if (!doc.pages.some((p) => p.id === pageId)) return doc

  return { ...doc, pages: doc.pages.map((p) => (p.id === pageId ? fn(p) : p)) }
}

export function applyDesignOp<T extends Doc>(doc: T, op: DesignOp): T {
  switch (op.op) {
    case 'rename':
      return { ...doc, name: op.name }
    case 'addPage': {
      if (doc.pages.some((p) => p.id === op.page.id)) return doc
      const page: DesignPage = { id: op.page.id, name: op.page.name, objects: [], links: [] }
      const at = op.after ? doc.pages.findIndex((p) => p.id === op.after) : -1
      const pages =
        at >= 0
          ? [...doc.pages.slice(0, at + 1), page, ...doc.pages.slice(at + 1)]
          : [...doc.pages, page]

      return { ...doc, pages }
    }
    case 'renamePage':
      return withPage(doc, op.pageId, (p) => ({ ...p, name: op.name })) as T
    case 'deletePage':
      return doc.pages.length > 1
        ? { ...doc, pages: doc.pages.filter((p) => p.id !== op.pageId) }
        : doc
    case 'reorderPages': {
      const known = new Map(doc.pages.map((p) => [p.id, p]))
      const ordered = op.pageIds.flatMap((id) => {
        const page = known.get(id)

        if (!page) return []
        known.delete(id)

        return [page]
      })

      return { ...doc, pages: [...ordered, ...doc.pages.filter((p) => known.has(p.id))] }
    }
    case 'upsertObjects':
      return withPage(doc, op.pageId, (p) => {
        const objects = upsert(p.objects, op.objects, op.changed)

        return { ...p, objects, links: validLinks(objects, p.links) }
      }) as T
    case 'deleteObjects':
      return withPage(doc, op.pageId, (p) => {
        const gone = new Set(op.objectIds)
        const objects = p.objects.filter((o) => !gone.has(o.id))

        return { ...p, objects, links: validLinks(objects, p.links) }
      }) as T
    case 'upsertLinks':
      return withPage(doc, op.pageId, (p) => ({
        ...p,
        links: validLinks(p.objects, upsert(p.links, op.links, op.changed)),
      })) as T
    case 'deleteLinks':
      return withPage(doc, op.pageId, (p) => {
        const gone = new Set(op.linkIds)

        return { ...p, links: p.links.filter((l) => !gone.has(l.id)) }
      }) as T
  }
}

export function applyDesignOps<T extends Doc>(doc: T, ops: DesignOp[]): T {
  return ops.reduce(applyDesignOp, doc)
}

// `===` first: a screen's HTML is long, and equal strings need no serialising.
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
const UPSERT_CHUNK = 500

function changedFields<T extends object>(before: T, after: T): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !same(before[key as keyof T], after[key as keyof T]),
  )
}

function diffById<T extends { id: string }>(
  before: T[],
  after: T[],
): { upserts: T[]; changed: Record<string, string[]>; deletes: string[] } {
  const was = new Map(before.map((item) => [item.id, item]))
  const changed: Record<string, string[]> = {}
  // Objects are immutable here: an untouched one keeps its reference, so most
  // are never compared field by field.
  const upserts = after.filter((item) => {
    const prev = was.get(item.id)

    if (!prev) return true
    if (prev === item) return false
    const fields = changedFields(prev, item)

    // Another type is written whole: the old type's field names are not fields of the new one.
    if (fields.length && !fields.includes('type')) changed[item.id] = fields

    return fields.length > 0
  })
  const now = new Set(after.map((item) => item.id))
  const deletes = before.filter((item) => !now.has(item.id)).map((item) => item.id)

  return { upserts, changed, deletes }
}

/** The ops that turn `base` into `local`: what this client changed since it last synced. */
export function diffDesignOps(base: Doc, local: Doc): DesignOp[] {
  const ops: DesignOp[] = []

  if (base.name !== local.name) ops.push({ op: 'rename', name: local.name })
  const basePages = new Map(base.pages.map((p) => [p.id, p]))
  const localIds = new Set(local.pages.map((p) => p.id))

  for (const page of base.pages) {
    if (!localIds.has(page.id)) ops.push({ op: 'deletePage', pageId: page.id })
  }
  local.pages.forEach((page, index) => {
    const before = basePages.get(page.id)

    if (!before) {
      const previous = local.pages[index - 1]

      ops.push({
        op: 'addPage',
        page: { id: page.id, name: page.name },
        after: previous ? previous.id : null,
      })
    } else if (before.name !== page.name) {
      ops.push({ op: 'renamePage', pageId: page.id, name: page.name })
    }
    const objects = diffById(before?.objects ?? [], page.objects)
    const links = diffById(before?.links ?? [], page.links)

    if (objects.deletes.length) {
      ops.push({ op: 'deleteObjects', pageId: page.id, objectIds: objects.deletes })
    }
    // The server takes at most UPSERT_CHUNK objects per op.
    for (let i = 0; i < objects.upserts.length; i += UPSERT_CHUNK) {
      ops.push({
        op: 'upsertObjects',
        pageId: page.id,
        objects: objects.upserts.slice(i, i + UPSERT_CHUNK),
        changed: objects.changed,
      })
    }
    if (links.deletes.length)
      ops.push({ op: 'deleteLinks', pageId: page.id, linkIds: links.deletes })
    for (let i = 0; i < links.upserts.length; i += UPSERT_CHUNK) {
      ops.push({
        op: 'upsertLinks',
        pageId: page.id,
        links: links.upserts.slice(i, i + UPSERT_CHUNK),
        changed: links.changed,
      })
    }
  })
  const baseOrder = base.pages.filter((p) => localIds.has(p.id)).map((p) => p.id)
  const localOrder = local.pages.filter((p) => basePages.has(p.id)).map((p) => p.id)

  if (!same(baseOrder, localOrder))
    ops.push({ op: 'reorderPages', pageIds: local.pages.map((p) => p.id) })

  return ops
}

/**
 * Three-way merge for an external edit (the agent, a teammate): the remote
 * document with this client's unsynced changes replayed on top, so neither
 * side's work is lost. Field-level: only the same field edited on both sides
 * keeps the local value.
 */
export function mergeDesign(base: Design, local: Design, remote: Design): Design {
  return applyDesignOps(remote, diffDesignOps(base, local))
}

/** Their upsert on an undo step: what the step changed since `from` stays its own. */
function ontoItems<T extends { id: string }>(theirs: T[], from: T[] = [], step: T[] = []): T[] {
  const ids = new Set(theirs.map((item) => item.id))
  const only = (items: T[]) => items.filter((item) => ids.has(item.id))

  return mergeById(only(from), only(step), theirs)
}

function ontoStep(op: DesignOp, from: Doc, step: Doc): DesignOp {
  if (op.op !== 'upsertObjects' && op.op !== 'upsertLinks' && op.op !== 'renamePage') return op
  const was = from.pages.find((p) => p.id === op.pageId)
  const mine = step.pages.find((p) => p.id === op.pageId)

  if (op.op === 'upsertObjects') {
    return { ...op, objects: ontoItems(op.objects, was?.objects, mine?.objects) }
  }
  if (op.op === 'upsertLinks') return { ...op, links: ontoItems(op.links, was?.links, mine?.links) }

  // A page this step renamed keeps that name.
  return was && mine && mine.name !== was.name ? { ...op, name: mine.name } : op
}

/**
 * Someone else's change took the design from `from` to `to`: what that does to
 * an undo step. The difference is worked out once, so a step costs what changed
 * rather than the whole design, and nothing when nothing did.
 */
export function rebaser(from: Design, to: Design): (pages: DesignPage[]) => DesignPage[] {
  const ops = diffDesignOps(from, to)
  const gone = new Set(ops.flatMap((op) => (op.op === 'deletePage' ? [op.pageId] : [])))

  return (pages) => {
    // A design keeps one page, so a step holding only pages they deleted would keep one.
    if (pages.every((p) => gone.has(p.id))) return to.pages
    const step: Doc = { name: from.name, pages }

    return ops.reduce((doc, op) => applyDesignOp(doc, ontoStep(op, from, doc)), step).pages
  }
}
