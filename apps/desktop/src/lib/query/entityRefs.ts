import { queryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryKeys } from './keys.ts'

import type { EntityRef, ResolvedEntityRef } from '../../api/entity-ref-types.ts'

type Read = (teamId: string, refs: EntityRef[]) => Promise<{ refs: ResolvedEntityRef[] }>
type Waiter = { ref: EntityRef; done: (ref: ResolvedEntityRef) => void; fail: (e: unknown) => void }

// The most one resolve call takes.
const BATCH = 50
const queued = new Map<string, Waiter[]>()
const key = (ref: EntityRef) => `${ref.kind}:${ref.id}`

/**
 * What one ref is now. Every ref asked in the same tick goes in one call per
 * team, so a chat of posts naming objects reads them together, not one by one.
 */
export function resolveBatched(
  teamId: string,
  ref: EntityRef,
  read: Read = (id, refs) => api.agentResolveEntityRefs(id, refs),
): Promise<ResolvedEntityRef> {
  return new Promise((done, fail) => {
    const waiters = queued.get(teamId)

    if (waiters) {
      waiters.push({ ref, done, fail })

      return
    }
    queued.set(teamId, [{ ref, done, fail }])
    queueMicrotask(() => {
      const all = queued.get(teamId) ?? []

      queued.delete(teamId)
      void flush(teamId, all, read)
    })
  })
}

async function flush(teamId: string, waiters: Waiter[], read: Read) {
  const refs = [...new Map(waiters.map((waiter) => [key(waiter.ref), waiter.ref])).values()]
  const batches = Array.from({ length: Math.ceil(refs.length / BATCH) }, (_, i) =>
    refs.slice(i * BATCH, (i + 1) * BATCH),
  )

  await Promise.all(
    batches.map(async (batch) => {
      const keys = new Set(batch.map(key))
      const asked = waiters.filter((waiter) => keys.has(key(waiter.ref)))

      try {
        const found = new Map((await read(teamId, batch)).refs.map((ref) => [key(ref), ref]))

        // One the answer leaves out is one the viewer cannot see.
        for (const { ref, done } of asked)
          done(found.get(key(ref)) ?? { ...ref, accessible: false })
      } catch (error) {
        for (const { fail } of asked) fail(error)
      }
    }),
  )
}

/** One object a post names, read again when its conversation changes (agentChanges). */
export const entityRefQuery = (teamId: string, ref: EntityRef) =>
  queryOptions({
    queryKey: queryKeys.entityRef(teamId, ref.kind, ref.id),
    queryFn: () => resolveBatched(teamId, ref),
    staleTime: 30_000,
  })
