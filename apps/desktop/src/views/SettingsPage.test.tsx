import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useEffect, useState } from 'react'

// Only the Escape listener is under test; the sections stay out.
const nothing = () => null

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })
Object.defineProperty(globalThis, 'requestAnimationFrame', {
  configurable: true,
  value: (run: () => void) => setTimeout(run),
})
Object.defineProperty(globalThis, 'cancelAnimationFrame', {
  configurable: true,
  value: clearTimeout,
})
Object.assign(dom, { api: { pointState: async () => ({ supported: false }) } })

const { DetailSidebarTransition } = await import('../components/DetailSidebarTransition')

// Stands in for a section with a row's detail pane open, such as the audit log.
function SectionWithPane() {
  const [open, setOpen] = useState(true)

  return open
    ? createElement(DetailSidebarTransition, {
        onClose: () => setOpen(false),
        children: () => null,
      })
    : null
}

const pressEscape = () =>
  act(async () => {
    document.body.dispatchEvent(
      new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as never,
    )
  })

mock.module('./settings/ArchivedChatsSection', () => ({ ArchivedChatsSection: nothing }))
mock.module('./settings/BillingSection', () => ({ BillingSection: nothing }))
// Stands in for Computers with a runtime's panel open, or slid shut and left inert.
let runtimePanelShut = false

mock.module('./settings/ComputersSection', () => ({
  ComputersSection: () =>
    createElement('aside', { className: 't-agent-panel', inert: runtimePanelShut }),
}))
mock.module('./settings/personalSections', () => ({
  AuditSection: SectionWithPane,
  MembersSection: nothing,
}))
mock.module('./settings/SettingsNavPanel', () => ({ SettingsNav: nothing }))
mock.module('./settings/SettingsSectionBody', () => ({ SettingsSectionBody: nothing }))
mock.module('./settings/TeamPageSections', () => ({
  MemoriesSection: nothing,
  NoTeam: nothing,
  SkillsSection: nothing,
}))

const { SettingsPage } = await import('./SettingsPage')

test('Escape closes an open dialog before it leaves Settings', async () => {
  const { flushSync } = await import('react-dom')
  const { createRoot } = await import('react-dom/client')
  const { Modal } = await import('../components/Modal')

  // Browsers skip a listener removed during the dispatch; happy-dom still calls it.
  const add = document.addEventListener.bind(document)
  const remove = document.removeEventListener.bind(document)
  const subscribed = new Map<EventListener, EventListener>()

  document.addEventListener = (type: string, listener: EventListener) => {
    const call = (event: Event) => {
      if (subscribed.get(listener) === call) listener(event)
    }

    subscribed.set(listener, call)
    add(type, call)
  }
  document.removeEventListener = (type: string, listener: EventListener) => {
    remove(type, subscribed.get(listener) ?? listener)
    subscribed.delete(listener)
  }

  // A chart's tooltip listens on the document from before the dialog opens, and renders on
  // Escape while the key is still being dispatched, taking a pending render of the host with it.
  let rerenderHost: () => void

  document.addEventListener('keydown', () => flushSync(() => rerenderHost()))

  // Unmounted by its parent on close, as the Settings dialogs are.
  function Dialog() {
    const [open, setOpen] = useState(true)
    const [, setRender] = useState(0)

    useEffect(() => {
      rerenderHost = () => setRender((count) => count + 1)
    }, [])

    return open
      ? createElement(Modal, {
          open,
          onClose: () => setOpen(false),
          title: 'Share',
          children: null,
        })
      : null
  }
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)
  let closed = 0

  await act(async () =>
    root.render(
      createElement(
        'div',
        null,
        createElement(SettingsPage, {
          onClose: () => closed++,
          team: undefined,
          user: { id: 'me' } as never,
          onUserUpdated: nothing,
          onTeamUpdated: nothing,
          onTeamRemoved: nothing,
          onSignOut: nothing,
        }),
        createElement(Dialog),
      ),
    ),
  )
  await pressEscape()
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(closed, 0)

  await pressEscape()
  assert.equal(closed, 1)

  await act(async () => root.unmount())
})

test('Escape closes an open detail pane before it leaves Settings', async () => {
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)
  let closed = 0

  await act(async () =>
    root.render(
      createElement(SettingsPage, {
        onClose: () => closed++,
        initialSection: 'workspace.audit',
        team: undefined,
        user: { id: 'me' } as never,
        onUserUpdated: nothing,
        onTeamUpdated: nothing,
        onTeamRemoved: nothing,
        onSignOut: nothing,
      }),
    ),
  )
  const pane = () => container.querySelector('.t-detail-sidebar-frame')

  await pressEscape()
  assert.equal(closed, 0)

  // The pane leaves once it has slid shut.
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
  assert.equal(pane(), null)

  await pressEscape()
  assert.equal(closed, 1)

  await act(async () => root.unmount())
})

test('Settings leaves Escape to an open runtime panel, but not to a shut one', async () => {
  const { createRoot } = await import('react-dom/client')

  for (const [shut, expected] of [
    [false, 0],
    [true, 1],
  ] as const) {
    runtimePanelShut = shut
    const container = document.createElement('div')

    document.body.append(container)
    const root = createRoot(container)
    let closed = 0

    await act(async () =>
      root.render(
        createElement(SettingsPage, {
          onClose: () => closed++,
          initialSection: 'workspace.computers',
          team: undefined,
          user: { id: 'me' } as never,
          onUserUpdated: nothing,
          onTeamUpdated: nothing,
          onTeamRemoved: nothing,
          onSignOut: nothing,
        }),
      ),
    )
    await pressEscape()
    await act(async () => root.unmount())
    container.remove()
    assert.equal(closed, expected)
  }
})

// macOS sends the press that ends an IME composition twice, the second time as a plain Escape.
const escapeAt = (timeStamp: number, composing: boolean) =>
  act(async () => {
    const event = new dom.KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    const init = { timeStamp, isComposing: composing, keyCode: composing ? 229 : 27 }

    for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value })
    document.body.dispatchEvent(event as never)
  })

test('Escape that ends an IME composition keeps Settings, and the next one leaves it', async () => {
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)
  let closed = 0

  await act(async () =>
    root.render(
      createElement(SettingsPage, {
        onClose: () => closed++,
        team: undefined,
        user: { id: 'me' } as never,
        onUserUpdated: nothing,
        onTeamUpdated: nothing,
        onTeamRemoved: nothing,
        onSignOut: nothing,
      }),
    ),
  )
  await escapeAt(1000, true)
  await escapeAt(1000, false)
  assert.equal(closed, 0)

  await escapeAt(1060, false)
  assert.equal(closed, 1)

  await act(async () => root.unmount())
})

test('Escape that ends an IME composition keeps a dialog and the Settings behind it', async () => {
  const { createRoot } = await import('react-dom/client')
  const { Modal } = await import('../components/Modal')

  function Dialog() {
    const [open, setOpen] = useState(true)

    return open
      ? createElement(Modal, {
          open,
          onClose: () => setOpen(false),
          title: 'New instruction',
          children: null,
        })
      : null
  }
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)
  let closed = 0

  await act(async () =>
    root.render(
      createElement(
        'div',
        null,
        createElement(SettingsPage, {
          onClose: () => closed++,
          team: undefined,
          user: { id: 'me' } as never,
          onUserUpdated: nothing,
          onTeamUpdated: nothing,
          onTeamRemoved: nothing,
          onSignOut: nothing,
        }),
        createElement(Dialog),
      ),
    ),
  )
  const dialogs = () => document.querySelectorAll('[role="dialog"]').length

  await escapeAt(2000, true)
  await escapeAt(2000, false)
  assert.deepEqual({ dialogs: dialogs(), closed }, { dialogs: 1, closed: 0 })

  await escapeAt(2060, false)
  assert.deepEqual({ dialogs: dialogs(), closed }, { dialogs: 0, closed: 0 })

  await act(async () => root.unmount())
})
