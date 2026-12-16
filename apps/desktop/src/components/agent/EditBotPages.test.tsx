import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

mock.module('./panel/RuntimeSelector', () => ({
  RuntimeSelector: ({ value, asField }: { value: { label: string } | null; asField?: boolean }) =>
    createElement('button', { 'data-as-field': String(asField === true) }, value?.label),
}))
mock.module('./AgentAvatarGrid', () => ({ AgentAvatarGrid: () => null }))
mock.module('./AvatarBackgroundPicker', () => ({ AvatarBackgroundPicker: () => null }))
mock.module('./BotAvatarImage', () => ({ BotAvatarImage: () => null }))
mock.module('./PublicBotField', () => ({ PublicBotField: () => null }))
mock.module('./BotPersonaField', () => ({
  BotPersonaField: ({
    value,
    disabled,
    onChange,
  }: {
    value: string | null
    disabled?: boolean
    onChange: (value: string) => void
  }) =>
    createElement('button', {
      'data-persona-field': String(value),
      disabled,
      onClick: () => onChange('coach'),
    }),
}))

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

const field = (container: Element) =>
  [...container.querySelectorAll('button')].find((button) =>
    button.textContent.includes('Studio Mac'),
  )

test('the owner picks where the Bot runs in the General page', async () => {
  const page = await render({ runtime })

  assert.equal(field(page.container)?.getAttribute('data-as-field'), 'true')
  assert.match(page.container.textContent, /Moving it takes effect right away/)
  await page.unmount()
})

test('without a runtime to pick, or without anything to pick it from, there is no Runtime field', async () => {
  const none = await render({})

  assert.equal(field(none.container), undefined)
  await none.unmount()
  const readOnly = await render({ runtime: { value: runtime.value } })

  assert.equal(field(readOnly.container), undefined)
  await readOnly.unmount()
})

test("the General page shows the Bot's personality and hands a pick to the dialog", async () => {
  const picked: string[] = []
  const page = await render({
    persona: { value: 'cheeky', onChange: (persona) => picked.push(persona) },
  })
  const personality = page.container.querySelector<HTMLButtonElement>('[data-persona-field]')

  assert.equal(personality?.getAttribute('data-persona-field'), 'cheeky')
  await act(async () => personality?.click())
  assert.deepEqual(picked, ['coach'])
  await page.unmount()
  const without = await render({})

  assert.equal(without.container.querySelector('[data-persona-field]'), null)
  await without.unmount()
})

test('the personality is locked while a pick is being applied', async () => {
  const page = await render({ persona: { value: null, onChange: () => null, busy: true } })

  assert.equal(
    page.container.querySelector<HTMLButtonElement>('[data-persona-field]')?.disabled,
    true,
  )
  await page.unmount()
})
