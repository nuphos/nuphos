import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

mock.module('./panel/RuntimeSelector', () => ({
  RuntimeSelector: ({ value, side }: { value: { label: string } | null; side?: string }) =>
    createElement('button', { 'data-runtime-chip': side }, value?.label),
}))
mock.module('./AgentAvatarGrid', () => ({ AgentAvatarGrid: () => null }))
mock.module('./AvatarBackgroundPicker', () => ({ AvatarBackgroundPicker: () => null }))
mock.module('./BotAvatarImage', () => ({ BotAvatarImage: () => null }))
mock.module('./PublicBotField', () => ({ PublicBotField: () => null }))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { createRoot } = await import('react-dom/client')
const { GeneralPage } = await import('./EditBotPages')

type Props = Parameters<typeof GeneralPage>[0]

async function render(props: Partial<Props>) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(
      createElement(GeneralPage, {
        name: 'Scout',
        onNameChange: () => null,
        onAvatarChange: () => null,
        background: 'none',
        ...props,
      } as Props),
    )
  })

  return { container, unmount: () => act(() => root.unmount()) }
}

const runtime = {
  value: { id: 'r1', provider: 'claude-code' as const, label: 'Studio Mac' },
  onSelect: () => null,
}

test('the owner picks where the Bot runs in the General page, the list opening below', async () => {
  const page = await render({ runtime })
  const chip = page.container.querySelector('[data-runtime-chip]')

  assert.equal(chip?.textContent, 'Studio Mac')
  assert.equal(chip?.getAttribute('data-runtime-chip'), 'bottom')
  assert.match(page.container.textContent, /Moving it takes effect right away/)
  await page.unmount()
})

test('without a runtime to pick, or without anything to pick it from, there is no Runtime field', async () => {
  const none = await render({})

  assert.equal(none.container.querySelector('[data-runtime-chip]'), null)
  await none.unmount()
  const readOnly = await render({ runtime: { value: runtime.value } })

  assert.equal(readOnly.container.querySelector('[data-runtime-chip]'), null)
  await readOnly.unmount()
})
