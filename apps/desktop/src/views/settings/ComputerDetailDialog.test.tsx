import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentDevice } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/ComputerDetailDialog.test.tsx

mock.module('../../components/Modal', () => ({
  Modal: (props: { title: string; children: ReactNode }) =>
    createElement('div', { role: 'dialog', 'aria-label': props.title }, props.children),
}))
mock.module('../../hooks/useRuntimeQuotas', () => ({ useRuntimeQuotas: () => new Map() }))
mock.module('./BoxDesk', () => ({
  DeskArt: (props: { children: ReactNode }) => createElement('div', null, props.children),
}))

const { ComputerDetailDialog } = await import('./ComputerDetailDialog')

const device = { deviceId: 'd1', label: 'Studio Mac', platform: 'darwin' } as unknown as AgentDevice
const account = (
  id: string,
  provider: string,
  extra: Record<string, unknown> = {},
): RuntimeInstance =>
  ({
    id,
    provider,
    name: id,
    status: 'active',
    ...extra,
    local: { online: true, signedIn: true, ...(extra.local as object) },
  }) as unknown as RuntimeInstance

async function mount(agents: RuntimeInstance[], calls: string[]) {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(ComputerDetailDialog, {
        teamId: 'team',
        on: true,
        device,
        agents,
        onSelect: (id: string) => calls.push(`select ${id}`),
        onSignIn: (id: string) => calls.push(`signIn ${id}`),
        onClose: () => {},
      }),
    ),
  )

  return { container, unmount: () => act(() => root.unmount()) }
}

const text = (node: { textContent: string | null } | null) => node?.textContent ?? ''

test('connected CLIs are listed first, each account with why it cannot run', async () => {
  const calls: string[] = []
  const { container, unmount } = await mount(
    [
      account('out', 'claude-code', { local: { signedIn: false } }),
      account('off', 'grok', { status: 'disabled' }),
      account('ok', 'codex'),
    ],
    calls,
  )

  try {
    const rows = [...container.querySelectorAll('li')].map((row) => text(row))

    assert.equal(rows.length, 3)
    assert.match(rows[0] ?? '', /Connected/)
    assert.match(rows[1] ?? '', /Not connected/)
    assert.match(rows[2] ?? '', /Disabled/)
    assert.match(text(container), /3 CLIs · 3 accounts/)

    const signIn = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Sign in',
    )

    await act(() => signIn?.click())
    assert.deepEqual(calls, ['signIn out'])
  } finally {
    await unmount()
  }
})

test('a computer with no runtime says so', async () => {
  const { container, unmount } = await mount([], [])

  try {
    assert.match(text(container), /No runtimes yet\./)
  } finally {
    await unmount()
  }
})

test('a single CLI with one account is counted in the singular', async () => {
  const { container, unmount } = await mount([account('a', 'claude')], [])

  try {
    assert.match(text(container), /1 CLI · 1 account(?!s)/)
  } finally {
    await unmount()
  }
})

test('a computer without readings says why instead of showing empty bars as live', async () => {
  const { container, unmount } = await mount([account('a', 'claude')], [])

  try {
    assert.match(text(container), /Waiting for metrics/)
  } finally {
    await unmount()
  }
})
