import assert from 'node:assert/strict'

import { afterEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Only the panel's Escape handling is under test; the page's data and parts stay out.
const nothing = () => null
const instance = { id: 'one', label: 'Claude Code' }
const aside = { current: null as unknown }

mock.module('../../hooks/useAccountLabelledInstances', () => ({
  useAccountLabelledInstances: () => [instance],
}))
mock.module('../../hooks/usePageAside', () => ({ usePageAside: () => aside.current }))
mock.module('../../hooks/useRuntimeInstances', () => ({
  useRuntimeInstances: () => ({ instances: [instance], loading: false }),
}))
mock.module('../../hooks/useRuntimeQuotas', () => ({ useRuntimeQuotas: () => new Map() }))
mock.module('../../hooks/useToolbarPrimaryAction', () => ({ useToolbarPrimaryAction: nothing }))
mock.module('../../hooks/useWorkspaceTab', () => ({
  useWorkspaceTab: () => ({ isActive: true }),
}))
mock.module('./AddAccountDialog', () => ({ AddAccountDialog: nothing }))
mock.module('./AddAgentDialog', () => ({ AddAgentDialog: nothing }))
mock.module('./AgentList', () => ({
  AgentList: ({ onSelect }: { onSelect: (id: string) => void }) =>
    createElement('button', { type: 'button', onClick: () => onSelect('one') }, 'Open'),
}))
mock.module('./BoxSection', () => ({ BoxSection: nothing }))
mock.module('./ReorderableSections', () => ({
  ReorderableSections: ({ sections }: { sections: { agents: unknown } }) => sections.agents,
}))
mock.module('./RuntimeInstanceCard', () => ({ RuntimeInstanceCard: nothing }))
mock.module('./sectionOrderPresentation', () => ({
  AGENT_SECTION_IDS: [],
  AGENT_SECTION_LABELS: {},
}))
mock.module('./TokenUsage', () => ({ TokenUsage: nothing }))
mock.module('./useSectionOrder', () => ({ useSectionOrder: () => ({}) }))

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { AgentSection } = await import('./AgentSection')

async function openPanel() {
  const container = document.createElement('div')
  const side = document.createElement('div')

  document.body.append(container, side)
  aside.current = side
  const root = createRoot(container)

  await act(async () =>
    root.render(
      createElement(AgentSection, {
        teamId: 'team',
        isAdmin: true,
        filter: '',
        refreshKey: 0,
        onCount: nothing,
        onLoading: nothing,
      }),
    ),
  )
  await act(async () => container.querySelector('button')!.click())
  const panel = side.querySelector('aside')!

  assert.equal(panel.hasAttribute('inert'), false)
  // bun awaits a promise, not act's bare thenable.
  cleanups.push(() => {
    root.unmount()
    container.remove()
    side.remove()
  })

  return panel
}

async function pressEscape(target: Element) {
  const escape = new dom.KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  })

  await act(async () => void target.dispatchEvent(escape as never))

  return escape
}

// Run after each test, so a failed assertion leaves no panel to the next one.
const cleanups: (() => void)[] = []

afterEach(async () => {
  await act(async () => cleanups.splice(0).forEach((cleanup) => cleanup()))
})

test('the Escape that closes the runtime panel is not left for the page behind it', async () => {
  const panel = await openPanel()
  const escape = await pressEscape(panel.querySelector('button')!)

  assert.equal(panel.hasAttribute('inert'), true)
  assert.equal(escape.defaultPrevented, true)
})

test('Escape closes the runtime panel while nothing in it has focus', async () => {
  const panel = await openPanel()
  const escape = await pressEscape(document.body)

  assert.equal(panel.hasAttribute('inert'), true)
  assert.equal(escape.defaultPrevented, true)
})

const claim = (event: Event) => event.preventDefault()

test('an Escape that a dialog has claimed leaves the runtime panel open', async () => {
  const panel = await openPanel()

  document.addEventListener('keydown', claim)
  cleanups.push(() => document.removeEventListener('keydown', claim))
  await pressEscape(document.body)

  assert.equal(panel.hasAttribute('inert'), false)
})
