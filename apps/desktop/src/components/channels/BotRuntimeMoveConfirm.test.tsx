import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useState } from 'react'

import type { ReactElement, ReactNode } from 'react'

// A shared control that asks before every move, as a move that changes trust does.
mock.module('./useBotRuntimeControl', () => ({
  useBotRuntimeControl: () => {
    const [pending, setPending] = useState(false)

    return {
      value: null,
      options: [],
      onSelect: () => setPending(true),
      ...(pending
        ? {
            confirm: {
              title: 'Move?',
              description: '',
              confirmLabel: 'Move',
              onConfirm: () => setPending(false),
              onCancel: () => setPending(false),
            },
          }
        : {}),
    }
  },
}))
mock.module('../../hooks/useAgentUpdates', () => ({ useAgentUpdates: () => ({}) }))
mock.module('../../hooks/useThisComputer', () => ({ useThisComputer: () => ({}) }))
mock.module('../../views/settings/useAgentDevices', () => ({ useAgentDevices: () => ({}) }))
mock.module('../agent/panel/usePickerFixes', () => ({
  usePickerFixes: () => ({ fixes: {}, dialogs: null }),
}))
mock.module('../agent/panel/useSessionConfig', () => ({ useSessionConfig: () => ({}) }))
mock.module('../agent/panel/selectorBoxes', () => ({ selectorBoxes: () => [{ id: 'box' }] }))
mock.module('../agent/panel/SelectorBoxMenu', () => ({
  SelectorBoxMenu: ({ onSelect }: { onSelect: (id: string) => void }) =>
    createElement('button', { type: 'button', 'data-pick': '', onClick: () => onSelect('b') }),
}))
mock.module('../ui/menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuTrigger: ({ render }: { render?: ReactElement }) => render ?? null,
  MenuContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuItem: () => null,
  MenuSeparator: () => null,
}))
mock.module('../ConfirmDialog', () => ({
  ConfirmDialog: ({ onClose }: { onClose: () => void }) =>
    createElement('button', { type: 'button', 'data-confirm': '', onClick: onClose }),
}))

const { useBotComposerControls } = await import('./useBotComposerControls')
const { RuntimeSelector } = await import('../agent/panel/RuntimeSelector')
const { BannerRuntimePicker } = await import('../agent/panel/BannerRuntimePicker')
const { RuntimeMoveConfirm } = await import('../agent/panel/RuntimeMoveConfirm')

// The chat as ChannelPane lays it out: the banner's picker, the Bot's details and one confirmation.
const Chat = () => {
  const { runtime, runtimeControl, moveConfirm } = useBotComposerControls([
    'team',
    'bot',
    true,
    { id: 'me' } as never,
    () => {},
    undefined,
  ])

  return createElement(
    'div',
    null,
    createElement(
      'div',
      { 'data-from': 'banner' },
      createElement(BannerRuntimePicker, { control: runtimeControl! }),
    ),
    createElement('div', { 'data-from': 'details' }, createElement(RuntimeSelector, runtime!)),
    createElement(RuntimeMoveConfirm, { confirm: moveConfirm }),
  )
}

test('the banner and Bot details ask to confirm a move once between them', async () => {
  const dom = new Window()

  Object.assign(globalThis, {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.createElement('div')
  const root = createRoot(host as never)
  const click = (selector: string) =>
    act(async () => (host.querySelector(selector) as unknown as HTMLElement).click())
  const dialogs = () => host.querySelectorAll('[data-confirm]').length

  await act(async () =>
    root.render(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Chat)),
    ),
  )
  await click('[data-from="banner"] [data-pick]')
  assert.equal(dialogs(), 1)
  await click('[data-confirm]')
  assert.equal(dialogs(), 0)
  await click('[data-from="details"] [data-pick]')
  assert.equal(dialogs(), 1)
  await act(async () => root.unmount())
  await dom.happyDOM.close()
})
