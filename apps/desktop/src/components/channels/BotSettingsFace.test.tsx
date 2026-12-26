import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const PHOTO = 'https://lh3.googleusercontent.com/a/photo'
const faces: unknown[][] = []
const renames: unknown[][] = []
let refuse = false
let cropErrors = 0

mock.module('../../api', () => ({
  api: {
    agentSetConversationAvatar: async (...args: unknown[]) => {
      faces.push(args)
      if (refuse) throw new Error('refused')
    },
    agentUploadConversationAvatar: async () => {
      if (refuse) throw new Error('refused')

      return { avatar: PHOTO }
    },
    agentRenameConversation: async (...args: unknown[]) => {
      renames.push(args)

      return { title: args[1] }
    },
    openSessionDesktop: async () => {},
  },
}))
// The crop itself needs a canvas; this stands in with what it does with `onSave`.
mock.module('../../views/settings/AvatarCropDialog', () => ({
  AvatarCropDialog: ({
    onSave,
    onClose,
  }: {
    onSave: (image: Uint8Array) => Promise<void>
    onClose: () => void
  }) =>
    createElement(
      'button',
      {
        type: 'button',
        id: 'save-photo',
        onClick: () =>
          void onSave(new Uint8Array([1])).then(onClose, () => {
            cropErrors += 1
          }),
      },
      'Save photo',
    ),
}))
mock.module('../ui/toast', () => ({ toast: { error: () => {}, apiError: () => {} } }))
mock.module('../agent/BotAvatarImage', () => ({ BotAvatarImage: () => null }))
mock.module('../agent/useTeamDirectory', () => ({ useTeamDirectory: () => [] }))
mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))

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
const { receiveAgentAvatars, agentAvatarBackground, agentAvatarPick } =
  await import('../../lib/agentAvatarChoices')
const { askBotFace } = await import('../../lib/botDetailsPanel')
const { BotSettingsFields } = await import('./BotSettingsFields')

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const find = (selector: string) =>
  dom.document.querySelector(selector) as unknown as HTMLElement | null
const press = (selector: string) =>
  act(async () => {
    const element = find(selector)

    assert.ok(element, selector)
    element.click()
    await settle()
  })
const trigger = 'button[aria-label="Change avatar"]'
const tints = '[role="radiogroup"][aria-label="Background"]'

async function mount(bot: string) {
  faces.length = 0
  refuse = false
  cropErrors = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(
      createElement(BotSettingsFields, {
        teamId: 'team-1',
        bot,
        title: 'Pip',
        canOpenDesktop: false,
        onEdited: () => {},
      }),
    )
    await settle()
  })

  return async () => {
    await act(() => root.unmount())
    container.remove()
  }
}

async function choosePhoto() {
  const input = find('input[type="file"]')

  assert.ok(input)
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new dom.File(['x'], 'me.png', { type: 'image/png' })],
  })
  await act(async () => {
    input.dispatchEvent(new dom.Event('change', { bubbles: true }) as unknown as Event)
    await settle()
  })
}

test('a picker asked for before the details mounted opens', async () => {
  receiveAgentAvatars([{ sessionId: 'asked', avatar: '07-ada' }], Date.now())
  askBotFace('asked')
  const unmount = await mount('asked')

  try {
    assert.ok(find('[role="dialog"][aria-label="Change avatar"]'))
  } finally {
    await unmount()
  }
})

test('a photo stays until a character is picked, the centred one included', async () => {
  receiveAgentAvatars([{ sessionId: 'photo', avatar: PHOTO }], Date.now())
  const unmount = await mount('photo')

  try {
    assert.equal(find(`img[src="${PHOTO}"]`) !== null, true)
    await press(trigger)
    assert.equal(find(tints), null)
    await press(trigger)
    assert.deepEqual(faces, [])
    assert.equal(agentAvatarPick('photo'), PHOTO)

    await press(trigger)
    await press('[aria-current="true"]')
    assert.ok(find(tints))
    await press(trigger)
    assert.equal(faces.length, 1)
    assert.notEqual(agentAvatarPick('photo'), PHOTO)
  } finally {
    await unmount()
  }
})

test('a refused face goes back, and can be saved again', async () => {
  receiveAgentAvatars(
    [{ sessionId: 'retry', avatar: '07-ada', avatarBackground: 'sky' }],
    Date.now(),
  )
  const unmount = await mount('retry')

  try {
    refuse = true
    await press(trigger)
    await press(`${tints} [aria-label="Mint"]`)
    await press(trigger)
    assert.equal(agentAvatarBackground('retry'), 'sky')

    refuse = false
    await press(trigger)
    assert.equal(find(`${tints} [aria-checked="true"]`)?.getAttribute('aria-label'), 'Sky')
    await press(`${tints} [aria-label="Mint"]`)
    await press(trigger)
    assert.equal(faces.length, 2)
    assert.equal(agentAvatarBackground('retry'), 'mint')
  } finally {
    await unmount()
  }
})

test('a failed upload is left to the crop dialog, and a good one is applied', async () => {
  receiveAgentAvatars([{ sessionId: 'upload', avatar: '07-ada' }], Date.now())
  const unmount = await mount('upload')

  try {
    refuse = true
    await press(trigger)
    await choosePhoto()
    await press('#save-photo')
    assert.equal(cropErrors, 1)
    assert.ok(find('#save-photo'), 'the crop is still there to retry')

    refuse = false
    await press('#save-photo')
    assert.equal(find('#save-photo'), null)
    assert.equal(agentAvatarPick('upload'), PHOTO)
  } finally {
    await unmount()
  }
})

test('renaming a photo Bot keeps its photo', async () => {
  receiveAgentAvatars([{ sessionId: 'renamed', avatar: PHOTO }], Date.now())
  const unmount = await mount('renamed')

  try {
    await press('[aria-label="Edit"]')
    const input = find('input[aria-label="Name"]') as HTMLInputElement | null

    assert.ok(input)
    const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

    await act(async () => {
      input.focus()
      setValue?.call(input, 'Dot')
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
      await settle()
    })
    await act(async () => {
      input.blur()
      await settle()
    })

    assert.equal(renames.length, 1)
    assert.ok(renames[0]?.includes('Dot'))
    assert.deepEqual(faces, [])
    assert.equal(agentAvatarPick('renamed'), PHOTO)
    assert.ok(find(`img[src="${PHOTO}"]`))
  } finally {
    await unmount()
  }
})
