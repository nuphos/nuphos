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

mock.module('../../hooks/useLocalRuntimeState', () => ({ useLocalRuntimeState: () => null }))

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
        kind: 'development',
        provider: PROVIDERS[i % PROVIDERS.length],
        label: `Runtime ${String(i)}`,
      }) as RuntimeInstance,
  )

/** The card's agents row for `count` runtimes, and the ids its rows were asked to open. */
async function deskAgents(
  count: number,
  {
    canAdd = true,
    dim = false,
    local = [],
  }: { canAdd?: boolean; dim?: boolean; local?: Partial<RuntimeInstance['local']>[] } = {},
) {
  const container = document.createElement('div')
  const selected: string[] = []
  /** What had focus as each runtime was opened: the panel gives focus back to it. */
  const focused: (Element | null)[] = []

  document.body.appendChild(container)
  const root = createRoot(container)

  await act(async () => {
    root.render(
      createElement(DeskAgents, {
        device: { deviceId: 'demo', label: 'Studio' } as AgentDevice,
        agents: agents(count).map((agent, i) =>
          local[i] ? ({ ...agent, local: local[i] } as RuntimeInstance) : agent,
        ),
        starting: false,
        away: false,
        dim,
        busy: false,
        here: false,
        onSelect: (id: string) => {
          selected.push(id)
          focused.push(document.activeElement)
        },
        onAdd: () => {},
        canAdd,
      }),
    )
  })
  const list = container.querySelector('button.desk-runtimes')

  return {
    selected,
    focused,
    list,
    name: list?.textContent,
    label: list?.getAttribute('aria-label'),
    marked: Boolean(list?.querySelector('.desk-runtimes-attention')),
    // The rows of the runtimes menu only, not of the + menu beside it.
    rows: [...(list?.closest('li')?.querySelectorAll('[data-item]') ?? [])] as HTMLElement[],
    unmount: () => act(() => root.unmount()),
  }
}

for (const [count, name] of [
  [1, '1 runtime'],
  [4, '4 runtimes'],
  [14, '14 runtimes'],
] as const)
  test(`${name}: one button lists every one by name`, async () => {
    const row = await deskAgents(count, { canAdd: true })

    try {
      assert.equal(row.name, name)
      assert.deepEqual(
        row.rows.map((item) => item.textContent).toSorted(),
        agents(count)
          .map((agent) => agent.label)
          .toSorted(),
      )
      await act(async () => row.rows[0]?.click())
      assert.deepEqual(row.selected, ['rt-0'])
    } finally {
      await row.unmount()
    }
  })

for (const [what, local] of [
  ['refused', { online: true, signedIn: false, signInRefused: true }],
  ['unavailable', { online: false }],
] as const)
  test(`a ${what} runtime on a running computer marks the closed button, and its name says so`, async () => {
    const row = await deskAgents(3, { local: [{ online: true, signedIn: true }, local] })

    try {
      assert.equal(row.label, '3 runtimes · Studio · Needs attention')
      assert.ok(row.marked)
    } finally {
      await row.unmount()
    }
  })

test('a runtime its computer reports signed out is not listed', async () => {
  const row = await deskAgents(3, {
    local: [
      { online: true, signedIn: null },
      { online: true, signedIn: false },
    ],
  })

  try {
    assert.equal(row.name, '2 runtimes')
    assert.equal(row.rows.length, 2)
  } finally {
    await row.unmount()
  }
})

test('nothing to attend to leaves the button plain, as does a computer that is not running', async () => {
  for (const options of [{}, { dim: true, local: [{ online: false }] }]) {
    const row = await deskAgents(3, options)

    try {
      assert.equal(row.label, '3 runtimes · Studio')
      assert.ok(!row.marked)
    } finally {
      await row.unmount()
    }
  }
})

test('a runtime opened from the list leaves focus on the button, which outlives the menu', async () => {
  const row = await deskAgents(3)

  try {
    row.rows[1]!.focus()
    await act(async () => row.rows[1]!.click())
    assert.equal(row.focused.length, 1)
    assert.ok(row.focused[0] === row.list)
  } finally {
    await row.unmount()
  }
})

test('a computer without runtimes shows no list, only +', async () => {
  const row = await deskAgents(0, { canAdd: true })

  try {
    assert.equal(row.name, undefined)
  } finally {
    await row.unmount()
  }
})
