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
// The picker as the image it shows and one button that uploads a cropped photo.
mock.module('../../views/settings/AvatarPicker', () => ({
  AvatarPicker: ({
    src,
    onUpload,
  }: {
    src?: string
    onUpload: (image: Uint8Array) => Promise<void>
  }) =>
    createElement(
      'button',
      { type: 'button', 'data-src': src, onClick: () => void onUpload(new Uint8Array([1, 2, 3])) },
      'Upload photo',
    ),
}))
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

Object.assign(dom, { api: { apiUrlSync: () => 'https://api.example.test/v1' } })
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
        onUpload: () => Promise.resolve(),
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

const picker = (container: Element) =>
  [...container.querySelectorAll('button')].find((button) =>
    button.textContent.includes('Upload photo'),
  )

test('the owner uploads a photo from the General page, applied without Save', async () => {
  const uploads: Uint8Array[] = []
  const page = await render({
    onUpload: (image) => {
      uploads.push(image)

      return Promise.resolve()
    },
  })

  await act(async () => picker(page.container)?.click())
  assert.deepEqual(uploads, [new Uint8Array([1, 2, 3])])
  assert.match(page.container.textContent, /A new photo takes effect right away, without Save/)
  await page.unmount()
})

test('the picker shows the photo a Bot wears, or its character', async () => {
  const photo = await render({ photo: 'https://lh3.googleusercontent.com/a/pip' })

  assert.equal(
    picker(photo.container)?.getAttribute('data-src'),
    'https://lh3.googleusercontent.com/a/pip',
  )
  await photo.unmount()
  const character = await render({ avatar: '07-ada.svg' })

  assert.equal(
    picker(character.container)?.getAttribute('data-src'),
    'https://api.example.test/bot-faces/07-ada.svg',
  )
  await character.unmount()
})
