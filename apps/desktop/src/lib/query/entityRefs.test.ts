import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveBatched } from './entityRefs.ts'

import type { EntityRef, ResolvedEntityRef } from '../../api/entity-ref-types.ts'

const todo = (id: string): EntityRef => ({ kind: 'todo', id })

test('refs asked together are read in one call per 50, each once, and a left-out one is unavailable', async () => {
  const calls: EntityRef[][] = []
  const read = async (_teamId: string, refs: EntityRef[]) => {
    calls.push(refs)

    return {
      refs: refs
        .filter((ref) => ref.id !== 'gone')
        .map(
          (ref) =>
            ({ ...ref, accessible: true, title: ref.id, status: 'open', target: {} }) as const,
        ) as ResolvedEntityRef[],
    }
  }
  const ids = [...Array.from({ length: 51 }, (_, i) => `t${String(i)}`), 't0', 'gone']
  const resolved = await Promise.all(ids.map((id) => resolveBatched('team', todo(id), read)))

  assert.deepEqual(
    calls.map((refs) => refs.length),
    [50, 2],
  )
  assert.equal(resolved[0]?.accessible, true)
  assert.deepEqual(resolved.at(-1), { kind: 'todo', id: 'gone', accessible: false })
})

const failingFor = async (teamId: string, refs: EntityRef[]) => {
  if (teamId === 'down') throw new Error('offline')

  return { refs: refs.map((ref) => ({ ...ref, accessible: false as const })) }
}

test('a failed call fails only the refs it asked for', async () => {
  const [down, up] = await Promise.allSettled([
    resolveBatched('down', todo('a'), failingFor),
    resolveBatched('up', todo('a'), failingFor),
  ])

  assert.equal(down.status, 'rejected')
  assert.equal(up.status, 'fulfilled')
})
