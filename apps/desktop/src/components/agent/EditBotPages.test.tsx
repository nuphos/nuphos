import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useState } from 'react'

// The answer to a personality pick, held until the test gives it.
let answer: ((result: { instructions?: string; current: null }) => void) | undefined
const resolved: string[] = []

mock.module('../../api', () => ({
  api: {
    agentResolveBotPersona: (instructions: string, next?: string) => {
      resolved.push(next ?? instructions)

      return next
        ? new Promise((done) => {
            answer = done
          })
        : Promise.resolve({ current: null, overBy: {} })
    },
  },
}))
mock.module('../ui/toast', () => ({ toast: { apiError: () => null } }))
mock.module('./summary/useTriggers', () => ({ useTriggers: () => ({ triggers: [] }) }))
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
const { AdvancedPage, GeneralPage } = await import('./EditBotPages')
const { useBotPersona } = await import('./useBotPersona')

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

async function renderAdvanced(props: Partial<Parameters<typeof AdvancedPage>[0]>) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(
      createElement(AdvancedPage, {
        teamId: 'team',
        sessionId: 'bot',
        name: 'Scout',
        instructions: '',
        onInstructionsChange: () => null,
        ...props,
      }),
    )
  })

  return { container, unmount: () => act(() => root.unmount()) }
}

test("the Advanced page shows the Bot's personality and hands a pick to the dialog", async () => {
  const picked: string[] = []
  const page = await renderAdvanced({
    persona: { value: 'cheeky', onChange: (persona) => picked.push(persona) },
  })
  const personality = page.container.querySelector<HTMLButtonElement>('[data-persona-field]')

  assert.equal(personality?.getAttribute('data-persona-field'), 'cheeky')
  await act(async () => personality?.click())
  assert.deepEqual(picked, ['coach'])
  await page.unmount()
  const without = await renderAdvanced({})

  assert.equal(without.container.querySelector('[data-persona-field]'), null)
  await without.unmount()
})

test('the personality is locked while a pick is being applied', async () => {
  const page = await renderAdvanced({
    persona: { value: null, onChange: () => null, busy: true },
  })

  assert.equal(
    page.container.querySelector<HTMLButtonElement>('[data-persona-field]')?.disabled,
    true,
  )
  await page.unmount()
})

test('instructions hold still while a delayed pick rewrites them, and typing is read once', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  let type: ((text: string) => void) | undefined
  const Harness = () => {
    const [instructions, setInstructions] = useState('')
    const persona = useBotPersona('team', true, instructions, setInstructions)

    type = setInstructions

    return createElement(AdvancedPage, {
      teamId: 'team',
      sessionId: 'bot',
      name: 'Scout',
      instructions,
      onInstructionsChange: setInstructions,
      persona: {
        value: persona.persona,
        onChange: (next) => void persona.choose(next),
        busy: persona.busy,
      },
    })
  }
  const textarea = () => container.querySelector('textarea') as unknown as HTMLTextAreaElement
  const pause = () => act(() => new Promise((done) => setTimeout(done, 600)))

  await act(async () => root.render(createElement(Harness)))
  for (const text of ['A', 'An', 'Ans']) await act(async () => type?.(text))
  await pause()
  assert.deepEqual(resolved, ['Ans'])
  await act(async () => container.querySelector<HTMLButtonElement>('[data-persona-field]')?.click())
  assert.equal(textarea().readOnly, true)
  await act(async () => answer?.({ instructions: 'Ans, coached.', current: null }))
  assert.equal(textarea().readOnly, false)
  assert.equal(textarea().value, 'Ans, coached.')
  await act(() => root.unmount())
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
