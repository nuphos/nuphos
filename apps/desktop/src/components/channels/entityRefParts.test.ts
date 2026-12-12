import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entityRefOfHref, entityRefsOf, entityState, linkEntityRefs } from './entityRefParts.ts'

import type { AgentPersistedMessage } from '../../api/agent-types'
import type { ResolvedEntityRef } from '../../api/entity-ref-types.ts'

const post = (parts: unknown[]) => ({ id: 'm', role: 'assistant', parts }) as AgentPersistedMessage
const ref = (fields: Partial<ResolvedEntityRef> & Pick<ResolvedEntityRef, 'kind' | 'status'>) =>
  ({ id: 'x', accessible: true, title: 'x', target: {}, ...fields }) as Extract<
    ResolvedEntityRef,
    { accessible: true }
  >
const now = new Date(2030, 0, 10, 12).getTime()

test('a post’s objects are its entity-ref parts of a known kind', () => {
  assert.deepEqual(
    entityRefsOf(
      post([
        { type: 'text', text: 'hi' },
        { type: 'entity-ref', kind: 'todo', id: 't1' },
        { type: 'entity-ref', kind: 'invoice', id: 'i1' },
        { type: 'entity-ref', kind: 'thread', id: 's1' },
      ]),
    ),
    [
      { kind: 'todo', id: 't1' },
      { kind: 'thread', id: 's1' },
    ],
  )
})

test('a nuphos link in prose becomes a chip link, and reads back as its object', () => {
  const text = linkEntityRefs('Closed [Launch notes](nuphos://todo/t1) today.')

  assert.equal(text, 'Closed [Launch notes](#ref:todo/t1) today.')
  assert.deepEqual(entityRefOfHref('#ref:todo/t1'), { kind: 'todo', id: 't1' })
  assert.equal(entityRefOfHref('#ref:invoice/i1'), null)
  assert.equal(entityRefOfHref('#mention:u1'), null)
  // An id resolve would refuse, or an escape, names nothing, so it cannot fail the reads it joins.
  const long = `[x](nuphos://todo/${'a'.repeat(101)})`

  assert.equal(linkEntityRefs(long), long)
  assert.equal(entityRefOfHref(`#ref:todo/${'a'.repeat(101)}`), null)
  assert.equal(entityRefOfHref('#ref:todo/%FF'), null)
  // Code stays as written.
  assert.equal(linkEntityRefs('```\n[a](nuphos://todo/t1)\n```'), '```\n[a](nuphos://todo/t1)\n```')
})

test('each object says its state in the tone the design gives it', () => {
  const overdue = new Date(2030, 0, 9, 9).toISOString()
  const later = new Date(2030, 0, 10, 17).toISOString()

  assert.deepEqual(entityState(ref({ kind: 'todo', status: 'open', dueAt: overdue }), now), {
    kind: 'Todo',
    state: `Overdue · ${new Date(overdue).toLocaleDateString([], { month: 'short', day: 'numeric' })}`,
    tone: 'attention',
  })
  assert.match(
    entityState(ref({ kind: 'todo', status: 'open', dueAt: later }), now).state ?? '',
    /^Due today, /,
  )
  assert.deepEqual(entityState(ref({ kind: 'todo', status: 'done', doneAt: overdue }), now), {
    kind: 'Todo',
    state: `Done · ${new Date(overdue).toLocaleDateString([], { month: 'short', day: 'numeric' })}`,
    tone: 'success',
  })
  assert.deepEqual(
    entityState(ref({ kind: 'trigger', status: 'paused', scheduleLabel: 'Weekdays at 09:00' })),
    { kind: 'Schedule', state: 'Weekdays at 09:00 · Paused', tone: 'warning' },
  )
  assert.equal(entityState(ref({ kind: 'trigger', status: 'expired' })).state, 'Ended')
  assert.equal(entityState(ref({ kind: 'decision', status: 'pending' })).tone, 'attention')
  assert.equal(entityState(ref({ kind: 'decision', status: 'withdrawn' })).struck, true)
  assert.deepEqual(entityState(ref({ kind: 'thread', status: 'running', bot: true })), {
    kind: 'Bot',
    state: 'Running',
    tone: 'success',
  })
  assert.deepEqual(entityState(ref({ kind: 'thread', status: 'idle' })), {
    kind: 'Task',
    state: 'Done',
    tone: 'quiet',
  })
  assert.equal(entityState(ref({ kind: 'thread', status: 'idle', bot: true })).state, undefined)
})
