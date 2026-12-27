import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/InstructionScopeSwitch.test.tsx

const { InstructionScopeSwitch } = await import('./InstructionScopeSwitch')

async function render(props: { scope?: 'team' | 'personal'; off: boolean; disabled: boolean }) {
  const dom = new Window()
  const calls: boolean[] = []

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
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(InstructionScopeSwitch, {
        scope: 'team',
        ...props,
        onChange: (v) => calls.push(v),
      }),
    ),
  )

  return {
    toggle: container.querySelector<HTMLButtonElement>('[role="switch"]'),
    calls,
    unmount: () => act(() => root.unmount()),
  }
}

test('turns a scope that is on off', async () => {
  const { toggle, calls, unmount } = await render({ off: false, disabled: false })

  assert.equal(toggle?.getAttribute('aria-checked'), 'true')
  await act(() => toggle?.click())
  assert.deepEqual(calls, [false])
  await unmount()
})

test('turns a scope that is off back on', async () => {
  const { toggle, calls, unmount } = await render({ off: true, disabled: false })

  assert.equal(toggle?.getAttribute('aria-checked'), 'false')
  await act(() => toggle?.click())
  assert.deepEqual(calls, [true])
  await unmount()
})

test('is locked for someone who cannot switch the scope', async () => {
  const { toggle, unmount } = await render({ off: false, disabled: true })

  assert.equal(toggle?.disabled, true)
  await unmount()
})

test('names the scope it switches', async () => {
  for (const [scope, off, name] of [
    ['team', false, 'Turn off team Instructions'],
    ['team', true, 'Turn on team Instructions'],
    ['personal', false, 'Turn off personal Instructions'],
    ['personal', true, 'Turn on personal Instructions'],
  ] as const) {
    const { toggle, unmount } = await render({ scope, off, disabled: false })

    assert.equal(toggle?.getAttribute('aria-label'), name)
    await unmount()
  }
})
