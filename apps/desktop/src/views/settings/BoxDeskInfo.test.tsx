import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentDevice } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'
import type { ReactNode } from 'react'

// The menu drawn flat, its rows as buttons: what is in it and what a row does, not how it opens.
mock.module('../../components/ui/menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuTrigger: ({ children, ...props }: { children: ReactNode }) =>
    createElement('button', { type: 'button', ...props }, children),
  MenuContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuItem: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) =>
    createElement('button', { type: 'button', 'data-item': true, onClick }, children),
  MenuSeparator: () => null,
  MenuGroupLabel: () => null,
}))

// The "Custom runtime" item asks whether this is the computer the app runs on; no desktop bridge here.
mock.module('../../hooks/useThisComputer', () => ({ useThisComputer: () => null }))

// Loaded before the window exists, as the app's language is picked from it at import.
const { DeskAgents } = await import('./BoxDeskInfo')
const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')

const PROVIDERS = ['codex', 'grok', 'claude-code', 'opencode', 'hermes', 'cursor', 'pi'] as const
const agents = (count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      ({
        id: `rt-${String(i)}`,
        kind: 'managed',
        provider: PROVIDERS[i % PROVIDERS.length],
        label: `Runtime ${String(i)}`,
      }) as RuntimeInstance,
  )

/** The card's agents row for `count` runtimes, and the ids its rows were asked to open. */
async function deskAgents(count: number, { canAdd, ask }: { canAdd: boolean; ask?: string }) {
  const container = document.createElement('div')
  const selected: string[] = []

  document.body.appendChild(container)
  const root = createRoot(container)

  await act(async () => {
    root.render(
      createElement(DeskAgents, {
        device: { deviceId: 'demo', label: 'Studio' } as AgentDevice,
        agents: agents(count),
        starting: false,
        away: false,
        dim: false,
        busy: false,
        onSelect: (id: string) => selected.push(id),
        onAdd: () => {},
        canAdd,
        ask,
      }),
    )
  })
  const cells = [...container.querySelectorAll('ul.desk-agents > li')]
  const more = container.querySelector('button[aria-label$="more"]')

  return {
    selected,
    // The note is a line of its own, not a cell.
    cells: cells.filter((cell) => !cell.classList.contains('desk-note')),
    note: cells.find((cell) => cell.classList.contains('desk-note'))?.textContent,
    more: more?.textContent,
    // The rows of the +N menu only, not of the + menu beside it.
    rows: [...(more?.closest('li')?.querySelectorAll('[data-item]') ?? [])] as HTMLElement[],
    unmount: () => act(() => root.unmount()),
  }
}

// Two rows of three cells fit the 140px card beside a box; + takes one when it shows.
for (const [count, canAdd, more] of [
  [6, true, '+2'],
  [7, true, '+3'],
  [6, false, undefined],
  [7, false, '+2'],
] as const)
  test(`${String(count)} runtimes ${canAdd ? 'with' : 'without'} + stay within two rows`, async () => {
    const row = await deskAgents(count, { canAdd })

    try {
      assert.ok(row.cells.length <= 6, `${String(row.cells.length)} cells do not fit two rows`)
      assert.equal(row.more, more)
      if (!more) return
      const hidden = Number(more.slice(1))

      assert.equal(row.rows.length, hidden, 'The menu lists every runtime the row hides')
      await act(async () => row.rows.at(-1)?.click())
      assert.deepEqual(row.selected, [`rt-${String(count - 1)}`])
    } finally {
      await row.unmount()
    }
  })

test('five runtimes with + still show every tile', async () => {
  const row = await deskAgents(5, { canAdd: true })

  try {
    assert.equal(row.cells.length, 6)
    assert.equal(row.more, undefined)
  } finally {
    await row.unmount()
  }
})

test('someone who only uses the computer keeps two rows of cells and whom to ask', async () => {
  const row = await deskAgents(7, { canAdd: false, ask: 'Ask alice@demo.test' })

  try {
    assert.ok(row.cells.length <= 6, `${String(row.cells.length)} cells do not fit two rows`)
    assert.equal(row.more, '+2')
    assert.equal(row.note, 'Ask alice@demo.test')
  } finally {
    await row.unmount()
  }
})
