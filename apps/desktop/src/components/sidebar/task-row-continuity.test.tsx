import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useRef } from 'react'

import type { Item, Section } from './types'

mock.module('./use-inbox-badge', () => ({
  useInboxBadge: (_team: string, sections: unknown) => sections,
}))

/** The real list and reflow in happy-dom, where a row's top is its index and `animate` is counted. */
async function mountSidebar() {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    location: dom.location,
    localStorage: dom.localStorage,
    navigator: dom.navigator,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { value, configurable: true })
  Object.defineProperty(dom.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const index = this.parentElement ? Array.from(this.parentElement.children).indexOf(this) : 0

      return { top: this.dataset.taskReflowKey ? index * 40 : 0 }
    },
  })
  const counts = { moves: 0, canceled: 0 }

  Object.defineProperty(dom.HTMLElement.prototype, 'animate', {
    configurable: true,
    value: () => {
      counts.moves++

      return {
        cancel: () => {
          counts.canceled++
        },
      }
    },
  })
  const { createRoot } = await import('react-dom/client')
  const { SidebarSectionList } = await import('./sections-list')
  const { useTaskReflow } = await import('./useTaskReflow')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const props = {
    scope: { kind: 'team', teamId: 'continuity' },
    active: '',
    teamView: true,
    newChatActive: false,
    archivingIds: new Set<string>(),
    isGroupCollapsed: () => false,
    toggleGroup: () => {},
    favoriteMatch: () => {},
    canFavorite: () => false,
    toggleFavorite: () => {},
    onItemMenu: () => {},
    onSelect: () => {},
  } as const

  function List({ sections }: { sections: Section[] }) {
    const ref = useRef<HTMLDivElement>(null)

    useTaskReflow(ref)

    return createElement('div', { ref }, createElement(SidebarSectionList, { ...props, sections }))
  }
  const render = (sections: Section[]) => act(() => root.render(createElement(List, { sections })))
  const close = async () => {
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }

  return { dom, container, root, counts, render, close }
}

test('crossing the read boundary preserves real task rows, focus and the running move', async () => {
  const { dom, container, root, counts, render: show, close } = await mountSidebar()
  const { taskPageSections } = await import('./task-page-sections')
  const row = (id: string, unread: boolean): Item => ({
    key: `agent-session:${id}`,
    label: id,
    task: true,
    enabled: true,
    unread,
  })
  const render = (unread: string) =>
    show(taskPageSections([row('a', unread === 'a'), row('b', unread === 'b')]))

  try {
    await render('a')
    const a = container.querySelector('[data-task-reflow-key="agent-session:a"]')
    const b = container.querySelector('[data-task-reflow-key="agent-session:b"]')
    const button = a?.querySelector('button')

    assert.ok(a && b && button)
    ;(button as unknown as HTMLButtonElement).focus()
    const focused = dom.document.activeElement
    const spacing = b.getAttribute('class')

    await render('')
    assert.equal(container.querySelector('[data-task-reflow-key="agent-session:b"]'), b)
    assert.equal(b.getAttribute('class'), spacing)
    assert.equal(counts.moves, 0)

    await render('b')
    assert.equal(container.querySelector('[data-task-reflow-key="agent-session:a"]'), a)
    assert.equal(container.querySelector('[data-task-reflow-key="agent-session:b"]'), b)
    assert.equal(dom.document.activeElement, focused)
    assert.equal(counts.moves, 2)
    await render('b')
    assert.equal(counts.moves, 2)
    assert.equal(counts.canceled, 0)
    await act(() => root.unmount())
    assert.equal(counts.canceled, 2)
  } finally {
    await close()
  }
})

test('a chat that moves to the top of Bots slides, and so do the rows it passes', async () => {
  const { container, counts, render, close } = await mountSidebar()
  const bot: Item = { key: 'agent-session:bot', label: 'Bot', bot: true, enabled: true }
  const chat = (id: string): Item => ({
    key: `agent-session:${id}`,
    label: id,
    channel: true,
    enabled: true,
  })

  try {
    await render([{ items: [bot, chat('alpha'), chat('beta')] }])
    const keys = [...container.querySelectorAll('[data-task-reflow-key]')].map(
      (row) => (row as unknown as HTMLElement).dataset.taskReflowKey,
    )

    assert.deepEqual(keys, ['agent-session:bot', 'agent-session:alpha', 'agent-session:beta'])
    await render([{ items: [chat('beta'), bot, chat('alpha')] }])
    assert.equal(counts.moves, 3)
  } finally {
    await close()
  }
})
