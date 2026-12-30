import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useState } from 'react'

import type { ReactElement } from 'react'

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

// React reads the DOM it runs in once, on import.
const { createRoot } = await import('react-dom/client')
const { InlineRename } = await import('../components/ui/inline-rename')
const { NameStep } = await import('../views/bind-onprem/steps')
const { SshHostField } = await import('../views/settings/SshHostField')
const { SettingsNav } = await import('../views/settings/SettingsNavPanel')
const { TeammatePicker } = await import('../components/agent/TeammatePicker')
const { GalleryRail } = await import('../components/agent/panel/homeGalleryParts')
const { createEnvColumnsContext } = await import('../views/detail/env-columns-context')

const noop = () => undefined

async function mount(element: ReactElement) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  await act(async () => root.render(element))

  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

function press(field: Element, keyCode: number, isComposing: boolean) {
  return act(async () => {
    const event = new dom.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })

    Object.defineProperty(event, 'keyCode', { value: keyCode })
    Object.defineProperty(event, 'isComposing', { value: isComposing })
    field.dispatchEvent(event as never)
  })
}

/** The Enter that confirms a word, as browsers send it: during the composition, or just after. */
async function confirmWord(field: Element) {
  await press(field, 229, true)
  await press(field, 229, false)
}

const type = (field: HTMLInputElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
  })

test('rename field', async () => {
  const saved: string[] = []

  function Field() {
    const [editing, setEditing] = useState(true)

    return createElement(InlineRename, {
      value: 'Box',
      canEdit: true,
      editing,
      onEditingChange: setEditing,
      onSave: (label: string) => {
        saved.push(label)

        return Promise.resolve()
      },
      errorTitle: 'Rename failed',
      ariaLabel: 'Name',
    })
  }

  const { container, unmount } = await mount(createElement(Field))

  await type(container.querySelector('input')!, 'Studio')
  await confirmWord(container.querySelector('input')!)
  assert.deepEqual(saved, [])

  await press(container.querySelector('input')!, 13, false)
  assert.deepEqual(saved, ['Studio'])
  await unmount()
})

test('cluster name', async () => {
  let submitted = 0
  const { container, unmount } = await mount(
    createElement(NameStep, { label: 'acme', onChange: noop, onSubmit: () => submitted++ }),
  )

  await confirmWord(container.querySelector('input')!)
  assert.equal(submitted, 0)

  await press(container.querySelector('input')!, 13, false)
  assert.equal(submitted, 1)
  await unmount()
})

test('SSH host', async () => {
  Reflect.set(window, 'api', { sshHosts: () => Promise.resolve([]) })
  let submitted = 0
  const { container, unmount } = await mount(
    createElement(SshHostField, {
      value: 'me@host',
      onChange: noop,
      onSubmit: () => submitted++,
      disabled: false,
    }),
  )

  await confirmWord(container.querySelector('input')!)
  assert.equal(submitted, 0)

  await press(container.querySelector('input')!, 13, false)
  assert.equal(submitted, 1)
  await unmount()
})

test('settings search', async () => {
  const selected: string[] = []
  const Icon = () => null
  const { container, unmount } = await mount(
    createElement(SettingsNav, {
      groups: [{ title: 'You', items: [{ key: 'general', label: 'General', icon: Icon }] }],
      section: 'other',
      onSelect: (key: string) => selected.push(key),
      onBack: noop,
    } as never),
  )

  await confirmWord(container.querySelector('input')!)
  assert.deepEqual(selected, [])

  await press(container.querySelector('input')!, 13, false)
  assert.deepEqual(selected, ['general'])
  await unmount()
})

test('teammate search', async () => {
  const picked: string[] = []
  const ada = { id: '1', name: 'Ada', email: 'ada@example.com' }
  const { container, unmount } = await mount(
    createElement(TeammatePicker, {
      members: [ada],
      invitable: [ada],
      picked: [],
      disabled: false,
      onToggle: (member: { id: string }) => picked.push(member.id),
    } as never),
  )

  await type(container.querySelector('input')!, 'Ad')
  await confirmWord(container.querySelector('input')!)
  assert.deepEqual(picked, [])

  await press(container.querySelector('input')!, 13, false)
  assert.deepEqual(picked, ['1'])
  await unmount()
})

test('environment variable cell', async () => {
  let closed = 0
  const context = createEnvColumnsContext({
    setEditingCell: () => closed++,
  } as never)
  const { container, unmount } = await mount(
    createElement('input', { onKeyDown: context.handleEditKeyDown }),
  )

  await confirmWord(container.querySelector('input')!)
  assert.equal(closed, 0)

  await press(container.querySelector('input')!, 13, false)
  assert.equal(closed, 1)
  await unmount()
})

test('card search', async () => {
  let movedDown = 0
  const { container, unmount } = await mount(
    createElement(GalleryRail, {
      tabsId: 'cards',
      searchRef: { current: null },
      query: 'a',
      onQuery: noop,
      onSearchDown: () => movedDown++,
      category: 'all',
      onCategory: noop,
    } as never),
  )

  await confirmWord(container.querySelector('input')!)
  assert.equal(movedDown, 0)

  await press(container.querySelector('input')!, 13, false)
  assert.equal(movedDown, 1)
  await unmount()
})
