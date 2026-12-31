import { isDeepStrictEqual } from 'node:util'

import { ObjectId } from 'mongodb'

// Small Mongo fixture for the lifecycle state machine, including positional
// updates (by `placements.id` or a top-level $elemMatch) and duplicate-key
// behavior used by the placement lease.
type Doc = Record<string, any>
const valueAt = (doc: Doc, key: string): any =>
  key.split('.').reduce((value, part) => value?.[part], doc)

function matches(doc: Doc, query: Doc): boolean {
  return Object.entries(query).every(([key, expected]) => {
    if (key === '$or') return expected.some((part: Doc) => matches(doc, part))
    if (key === '$nor') return !expected.some((part: Doc) => matches(doc, part))
    // A path through an array matches when any element does, and a number indexes it, as in Mongo.
    const [head = key, ...rest] = key.split('.')

    if (rest.length && Array.isArray(doc[head]) && !/^\d+$/.test(rest[0]!))
      return doc[head].some((entry: Doc) => matches(entry, { [rest.join('.')]: expected }))
    const actual = valueAt(doc, key)

    // Like Mongo, an ObjectId is compared by value.
    if (expected instanceof ObjectId) return expected.equals(actual)
    // A whole array matches one with the same elements in the same order.
    if (Array.isArray(expected) && Array.isArray(actual)) return isDeepStrictEqual(actual, expected)
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      if ('$not' in expected) return !matches(doc, { [key]: expected.$not })
      if ('$elemMatch' in expected)
        return (
          Array.isArray(actual) && actual.some((entry: Doc) => matches(entry, expected.$elemMatch))
        )
      if ('$exists' in expected) return (actual !== undefined) === expected.$exists
      if ('$gte' in expected || '$lt' in expected)
        return (
          (!('$gte' in expected) || actual >= expected.$gte) &&
          (!('$lt' in expected) || actual < expected.$lt)
        )
      if ('$lte' in expected) return actual <= expected.$lte
      if ('$gt' in expected) return actual > expected.$gt
      // Like Mongo, an array or document is compared by value.
      if ('$ne' in expected && expected.$ne && typeof expected.$ne === 'object')
        return !isDeepStrictEqual(actual, expected.$ne)
      if ('$ne' in expected)
        return Array.isArray(actual) ? !actual.includes(expected.$ne) : actual !== expected.$ne
      if ('$in' in expected)
        return Array.isArray(actual)
          ? actual.some((value) => expected.$in.includes(value))
          : expected.$in.includes(actual)
    }

    return Array.isArray(actual) ? actual.includes(expected) : actual === expected
  })
}
// The aggregation operators the backend's pipeline updates use.
function evaluate(doc: Doc, expr: any): any {
  if (typeof expr === 'string' && expr.startsWith('$')) return doc[expr.slice(1)]
  if (Array.isArray(expr)) return expr.map((one) => evaluate(doc, one))
  if (!expr || typeof expr !== 'object' || expr instanceof Date) return expr
  if ('$ifNull' in expr) return evaluate(doc, expr.$ifNull[0]) ?? evaluate(doc, expr.$ifNull[1])
  if ('$add' in expr)
    return expr.$add.reduce((sum: number, one: any) => sum + Number(evaluate(doc, one)), 0)
  if ('$setUnion' in expr) {
    const all = expr.$setUnion.flatMap((one: any) => evaluate(doc, one))

    return all.filter(
      (one: any, i: number) =>
        all.findIndex((other: any) => JSON.stringify(other) === JSON.stringify(one)) === i,
    )
  }

  return Object.fromEntries(Object.entries(expr).map(([k, v]) => [k, evaluate(doc, v)]))
}

function update(doc: Doc, query: Doc, mutation: Doc) {
  if (Array.isArray(mutation)) {
    for (const stage of mutation)
      Object.assign(
        doc,
        Object.fromEntries(Object.entries(stage.$set ?? {}).map(([k, v]) => [k, evaluate(doc, v)])),
      )

    return
  }
  // Like Mongo, `$` names the element the query matched, before any $set changes it.
  const positional = new Map<string, Doc>()

  for (const [key, value] of Object.entries(mutation.$set ?? {})) {
    const parts = key.split('.')
    let parent = doc
    let arrayKey = ''

    while (parts.length > 1) {
      const part = parts.shift()!

      if (part === '$') {
        const element = query[arrayKey]?.$elemMatch

        if (!positional.has(arrayKey))
          positional.set(
            arrayKey,
            parent.find((entry: Doc) =>
              element ? matches(entry, element) : entry.id === query['placements.id'],
            ),
          )
        parent = positional.get(arrayKey)!
      } else {
        arrayKey = part
        parent[part] ??= {}
        parent = parent[part]
      }
    }
    parent[parts[0]!] = value
  }
  for (const key of Object.keys(mutation.$unset ?? {})) {
    const [head = key, tail, field] = key.split('.')

    if (tail === '$' && field) {
      const element = query[head]?.$elemMatch
      const entry = doc[head]?.find((candidate: Doc) => matches(candidate, element))

      if (entry) delete entry[field]
    } else if (tail === undefined) delete doc[key]
    else if (doc[head]) delete doc[head][tail]
  }
  for (const [key, value] of Object.entries<number>(mutation.$max ?? {})) {
    const [head = key, tail] = key.split('.')

    if (tail === undefined) doc[key] = Math.max(Number(doc[key] ?? value), value)
    else {
      doc[head] ??= {}
      doc[head][tail] = Math.max(Number(doc[head][tail] ?? value), value)
    }
  }
  for (const [key, value] of Object.entries<number>(mutation.$inc ?? {}))
    doc[key] = Number(doc[key] ?? 0) + value
  for (const [key, value] of Object.entries<Doc>(mutation.$addToSet ?? {})) {
    doc[key] ??= []
    const values = value && typeof value === 'object' && '$each' in value ? value.$each : [value]

    for (const entry of values) if (!doc[key].includes(entry)) doc[key].push(entry)
  }
  for (const [key, value] of Object.entries<Doc>(mutation.$push ?? {})) {
    doc[key] ??= []
    if (!value || typeof value !== 'object' || !('$each' in value)) doc[key].push(value)
    else {
      doc[key].push(...value.$each)
      if (value.$slice !== undefined) doc[key] = doc[key].slice(value.$slice)
    }
  }
  for (const [key, value] of Object.entries<Doc>(mutation.$pull ?? {})) {
    const drop = (entry: unknown) =>
      value && typeof value === 'object' && '$in' in value
        ? value.$in.includes(entry)
        : value && typeof value === 'object'
          ? Boolean(entry) && matches(entry as Doc, value)
          : entry === value

    doc[key] = (doc[key] ?? []).filter((entry: unknown) => !drop(entry))
  }
}
export function portabilityDb() {
  const stores = new Map<string, Doc[]>()
  const rows = (name: string) => {
    if (!stores.has(name)) stores.set(name, [])

    return stores.get(name)!
  }
  // A projection keeps what Mongo would: a test misses a field a read left out.
  // Dotted paths keep their whole top-level field.
  const project = (doc: Doc, projection?: Doc): Doc => {
    if (!projection) return doc
    const kept = new Set(Object.keys(projection).map((path) => path.split('.')[0]!))
    const including = Object.entries(projection).some(([key, on]) => key !== '_id' && on)

    return Object.fromEntries(
      Object.entries(doc).filter(([key]) =>
        key === '_id' ? projection._id !== 0 : including === kept.has(key) && projection[key] !== 0,
      ),
    )
  }
  const collection = (name: string) => ({
    find: (query: Doc, options?: Doc) => {
      let docs = () =>
        rows(name)
          .filter((doc) => matches(doc, query))
          .map((doc) => project(doc, options?.projection))
      // Rows come back in insertion order; the fixtures insert them in the order wanted.
      const cursor = {
        toArray: async () => docs(),
        project: () => cursor,
        map: (fn: (doc: Doc) => unknown) => {
          const unmapped = docs

          docs = () => unmapped().map(fn) as Doc[]

          return cursor
        },
        // Only a descending sort reorders; the rest keep insertion order.
        sort: (spec?: Record<string, number>) => {
          const [key, direction] = Object.entries(spec ?? {})[0] ?? []
          const unsorted = docs

          if (key && direction === -1)
            docs = () => unsorted().toSorted((a, b) => (b[key] as number) - (a[key] as number))

          return cursor
        },
        limit: (count: number) => {
          const unlimited = docs

          docs = () => unlimited().slice(0, count)

          return cursor
        },
      }

      return cursor
    },
    insertOne: async (doc: Doc) => {
      rows(name).push(doc)

      return { insertedId: doc._id }
    },
    findOne: async (query: Doc, options?: Doc) => {
      const doc = rows(name).find((entry) => matches(entry, query))

      return doc ? project(doc, options?.projection) : null
    },
    countDocuments: async (query: Doc) => rows(name).filter((doc) => matches(doc, query)).length,
    findOneAndUpdate: async (query: Doc, mutation: Doc, options?: Doc) => {
      let doc = rows(name).find((entry) => matches(entry, query))

      if (!doc && options?.upsert) {
        if (rows(name).some((entry) => entry._id === query._id))
          throw Object.assign(new Error('Duplicate key'), { code: 11000 })
        const created: Doc = { _id: query._id, ...mutation.$setOnInsert }

        rows(name).push(created)
        doc = created
      }
      const before = options?.returnDocument === 'before' && doc ? structuredClone(doc) : undefined

      if (doc) update(doc, query, mutation)

      return before ?? doc ?? null
    },
    updateOne: async (query: Doc, mutation: Doc, options?: Doc) => {
      const doc = await collection(name).findOneAndUpdate(query, mutation, options)

      return { matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 }
    },
    updateMany: async (query: Doc, mutation: Doc) => {
      const matched = rows(name).filter((doc) => matches(doc, query))

      for (const doc of matched) update(doc, query, mutation)

      return { matchedCount: matched.length, modifiedCount: matched.length }
    },
    deleteMany: async (query: Doc) => {
      const kept = rows(name).filter((doc) => !matches(doc, query))
      const deletedCount = rows(name).length - kept.length

      stores.set(name, kept)

      return { deletedCount }
    },
    deleteOne: async (query: Doc) => {
      const index = rows(name).findIndex((doc) => matches(doc, query))

      if (index >= 0) rows(name).splice(index, 1)

      return { deletedCount: index >= 0 ? 1 : 0 }
    },
  })

  return { rows, collection }
}
