import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { SettingsChangeCard } from './SettingsChangeCard'

import type { ToolPart } from './parts'

const part = {
  type: 'tool',
  toolCallId: 'c',
  toolName: 'update_self',
  state: 'output-available',
  output: {
    updated: ['title', 'instructions'],
    changes: {
      name: { from: 'Helper', to: 'Release Helper' },
      avatar: { from: '05-rembrandt', to: 'https://cdn.example.com/photos/abc.png' },
      instructions: { from: 'Be brief.\nWatch CI.', to: 'Be brief.\nWatch CI and releases.' },
    },
  },
} as ToolPart

test('the card shows a name before and after, and the instructions diff only when opened', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => root.render(createElement(SettingsChangeCard, { part })))
    const text = () => container.textContent ?? ''

    assert.match(text(), /Settings changed/)
    assert.match(text(), /Helper→Release Helper/)
    assert.doesNotMatch(text(), /Watch CI/)
    // The face by its name, and an uploaded photo without its address.
    assert.match(text(), /Rembrandt→Custom/)
    assert.doesNotMatch(text(), /cdn\.example\.com|05-rembrandt/)
    await act(async () => container.querySelector('button')?.click())
    // Every changed line has a sign and a spoken cue besides its colour.
    const lines = Array.from(container.querySelectorAll('pre > span')).map((line) => [
      line.children[0]?.textContent,
      line.children[1]?.textContent,
      line.children[2]?.textContent,
    ])

    assert.deepEqual(lines, [
      [' ', '', 'Be brief.'],
      ['−', 'Removed', 'Watch CI.'],
      ['+', 'Added', 'Watch CI and releases.'],
    ])
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})
