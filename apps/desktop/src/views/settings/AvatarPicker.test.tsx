import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

mock.module('./AvatarCropDialog', () => ({
  AvatarCropDialog: ({ file }: { file: File }) =>
    createElement('div', { role: 'dialog' }, file.name),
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
const { AvatarPicker } = await import('./AvatarPicker')

/** Renders the picker, pastes `files` on the page, and reports what the paste did. */
async function pasteOn(paste: boolean, files: File[], text = '', again?: File) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(
      createElement(AvatarPicker, {
        src: undefined,
        name: 'Scout',
        paste,
        onUpload: () => Promise.resolve(),
      }),
    )
  })
  const field = dom.document.createElement('input')

  dom.document.body.append(field)
  const pasteFiles = async (pasted: File[]) => {
    const event = new dom.Event('paste', { bubbles: true, cancelable: true })

    Object.defineProperty(event, 'clipboardData', {
      value: { files: pasted, getData: () => text },
    })
    await act(async () => {
      field.dispatchEvent(event)
    })

    return event
  }
  const event = await pasteFiles(files)

  if (again) await pasteFiles([again])
  const cropping = container.querySelector('[role="dialog"]')?.textContent

  await act(() => root.unmount())

  return { cropping, taken: event.defaultPrevented }
}

const image = () => new File([new Uint8Array([1])], 'copied.png', { type: 'image/png' })

test('a pasted image goes to the crop step', async () => {
  assert.deepEqual(await pasteOn(true, [image()]), { cropping: 'copied.png', taken: true })
})

test('pasted text is left to the field that has the focus', async () => {
  assert.deepEqual(await pasteOn(true, []), { cropping: undefined, taken: false })
})

test('a cell copied from a spreadsheet pastes into the field as text', async () => {
  assert.deepEqual(await pasteOn(true, [image()], 'A1'), { cropping: undefined, taken: false })
})

test('a second paste leaves the image being cropped alone', async () => {
  const other = new File([new Uint8Array([2])], 'other.png', { type: 'image/png' })

  assert.deepEqual(await pasteOn(true, [image()], '', other), {
    cropping: 'copied.png',
    taken: true,
  })
})

test('a picker that does not ask for paste ignores it', async () => {
  assert.deepEqual(await pasteOn(false, [image()]), { cropping: undefined, taken: false })
})
