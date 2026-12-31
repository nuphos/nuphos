import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/VaultItems.test.tsx

// As in VaultSharePicker.test.tsx: English first, then the window, then base-ui.
await import('../../i18n')
const dom = new Window()
const items = [
  { name: 'shared-here', updatedAt: '2026-12-01T00:00:00.000Z', deviceIds: ['mac', 'studio'] },
  { name: 'shared-elsewhere', updatedAt: '2026-12-01T00:00:00.000Z', deviceIds: ['studio'] },
]
const devices = [
  { id: 'mac', name: 'This Mac', state: 'enrolled' as const, fingerprint: 'FP-mac' },
  { id: 'studio', name: 'Studio Mac', state: 'enrolled' as const, fingerprint: 'FP-studio' },
  { id: 'office', name: 'Office iMac', state: 'enrolled' as const, fingerprint: 'FP-office' },
]

Object.assign(dom, { api: { vaultItems: async () => items, vaultGet: async () => 'plain-value' } })
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  navigator: dom.navigator,
  MutationObserver: dom.MutationObserver,
  ResizeObserver: dom.ResizeObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { VaultItems } = await import('./VaultItems')

async function render() {
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const view = createElement(VaultItems, { userId: 'user-1', thisDeviceId: 'mac', devices })

  await act(() =>
    root.render(createElement(QueryClientProvider, { client: new QueryClient() }, view)),
  )
  await act(() => new Promise((done) => setTimeout(done, 20)))
  /** The buttons of one item's card, by what they say. */
  const buttons = (name: string) => {
    const title = [...container.querySelectorAll('p')].find((p) => p.textContent === name)
    const card = title?.parentElement?.parentElement

    assert.ok(card, `a card for ${name}`)

    return [...card.querySelectorAll('button')] as unknown as HTMLElement[]
  }

  return { container, buttons, unmount: () => act(() => root.unmount()) }
}

const labels = (buttons: HTMLElement[]) =>
  buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)

test('only an item shared with this computer offers Show', async () => {
  const { container, buttons, unmount } = await render()

  assert.deepEqual(labels(buttons('shared-here')), ['Shared with', 'Show', 'Delete'])
  assert.deepEqual(labels(buttons('shared-elsewhere')), ['Shared with', 'Delete'])
  await act(async () => buttons('shared-here')[1]?.click())
  assert.match(container.textContent, /plain-value/)
  await unmount()
})

test('sharing can be changed only for an item shared with this computer', async () => {
  const { buttons, unmount } = await render()
  const office = () =>
    dom.document.body.querySelector('[role="checkbox"][aria-label="Office iMac"]') as unknown as
      HTMLElement | undefined

  await act(async () => buttons('shared-here')[0]?.click())
  assert.ok(office())
  assert.notEqual(office()?.getAttribute('aria-disabled'), 'true')
  await act(async () => buttons('shared-here')[0]?.click())
  await act(async () => buttons('shared-elsewhere')[0]?.click())
  assert.equal(office()?.getAttribute('aria-disabled'), 'true')
  await unmount()
})
