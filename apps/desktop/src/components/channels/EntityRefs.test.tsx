import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { EntityRef, ResolvedEntityRef } from '../../api/entity-ref-types'
import type { ReactNode } from 'react'

const known = new Map<string, ResolvedEntityRef>()
const todo = (id: string, title: string): ResolvedEntityRef => ({
  kind: 'todo',
  id,
  accessible: true,
  title,
  status: 'open',
  target: { sessionId: 's1' },
})

for (const n of [1, 2, 3, 4, 5])
  known.set(`todo:t${String(n)}`, todo(`t${String(n)}`, `Todo ${String(n)}`))
known.set('decision:d1', {
  kind: 'decision',
  id: 'd1',
  accessible: true,
  title: 'Ship the beta?',
  status: 'pending',
  target: { sessionId: 's1' },
})

// A teammate's public Bot the viewer cannot open still shows its name.
known.set('thread:dog', { kind: 'thread', id: 'dog', accessible: false, bot: true, name: 'Dog' })
known.set('trigger:g1', {
  kind: 'trigger',
  id: 'g1',
  accessible: true,
  title: 'Nightly digest',
  status: 'active',
  target: {},
})

mock.module('../../lib/query/entityRefs', () => ({
  entityRefQuery: (teamId: string, ref: EntityRef) => ({
    queryKey: ['team', teamId, 'entity-ref', ref.kind, ref.id],
    queryFn: () =>
      ref.id === 'broken'
        ? Promise.reject(new Error('resolve failed'))
        : Promise.resolve(known.get(`${ref.kind}:${ref.id}`) ?? { ...ref, accessible: false }),
    retry: false,
  }),
}))

const { EntityChip, EntityTray } = await import('./EntityRefs')

test('a post shows three objects, a row for the rest, and chips that open or say unavailable', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const opened: string[] = []
  const onOpen = (entity: { id: string }) => opened.push(entity.id)
  const render = async (node: ReactNode) => {
    await act(() =>
      root.render(createElement(QueryClientProvider, { client: new QueryClient() }, node)),
    )
    // The reads settle.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  }
  const buttons = () => [...container.querySelectorAll('button')] as unknown as HTMLElement[]

  try {
    const refs = [1, 2, 3, 4, 5].map((n) => ({ kind: 'todo' as const, id: `t${String(n)}` }))

    await render(createElement(EntityTray, { teamId: 'team', refs, onOpen }))
    assert.deepEqual(
      buttons().map((button) => button.textContent),
      ['Todo 1Todo', 'Todo 2Todo', 'Todo 3Todo', '+2 more'],
    )
    act(() => buttons()[1]?.click())
    assert.deepEqual(opened, ['t2'])

    await render(
      createElement('p', null, [
        createElement(EntityChip, {
          key: 'open',
          teamId: 'team',
          entity: { kind: 'decision', id: 'd1' },
          onOpen,
          children: 'Ship it?',
        }),
        createElement(EntityChip, {
          key: 'gone',
          teamId: 'team',
          entity: { kind: 'todo', id: 'gone' },
          onOpen,
          children: 'Gone',
        }),
        // A read that fails reads as unavailable rather than loading on.
        createElement(EntityChip, {
          key: 'broken',
          teamId: 'team',
          entity: { kind: 'todo', id: 'broken' },
          onOpen,
          children: 'Broken',
        }),
        createElement(EntityChip, {
          key: 'dog',
          teamId: 'team',
          entity: { kind: 'thread', id: 'dog' },
          onOpen,
          children: 'Dog',
        }),
        // A Trigger with no Bot has nowhere to open.
        createElement(EntityChip, {
          key: 'trigger',
          teamId: 'team',
          entity: { kind: 'trigger', id: 'g1' },
          onOpen,
          children: 'Digest',
        }),
      ]),
    )
    assert.deepEqual(
      buttons().map((button) => button.textContent),
      ['Ship the beta?'],
    )
    assert.equal(container.textContent, 'Ship the beta?UnavailableUnavailableDogNightly digest')
    act(() => buttons()[0]?.click())
    assert.deepEqual(opened, ['t2', 'd1'])
  } finally {
    act(() => root.unmount())
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})
