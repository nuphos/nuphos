import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { LocalAgentProvider } from '../../../api'
import type { RuntimeStatuses } from './runtimeStatuses'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

// The rows have their own tests; here each one only says which kind it is.
mock.module('./RuntimeRow', () => ({
  RuntimeRow: (props: { provider: string; status: string }) =>
    createElement('li', { 'data-kind': 'row' }, `${props.provider}:${props.status}`),
  MissingRuntimeRow: (props: { provider: string }) =>
    createElement('li', { 'data-kind': 'missing' }, `${props.provider}:missing`),
}))
mock.module('../../../components/agent/panel/icons', () => ({ AgentProviderIcon: () => null }))

const { RuntimeGroups } = await import('./LocalRuntimes')
const { LOCAL_AGENT_PROVIDERS } = await import('../../../api/local-agent-providers')
const { AGENT_INSTALL } = await import('../../settings/agentInstall')
const { createRoot } = await import('react-dom/client')

const all = (status: RuntimeStatuses[LocalAgentProvider]) =>
  Object.fromEntries(LOCAL_AGENT_PROVIDERS.map((provider) => [provider, status])) as RuntimeStatuses

async function render(statuses: RuntimeStatuses) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(createElement(RuntimeGroups, { statuses })))

  return {
    text: () => container.textContent ?? '',
    sections: () =>
      [...container.querySelectorAll('section')].map((section) => ({
        title: section.querySelector('h3')?.textContent ?? null,
        label: section.querySelector('ul')?.getAttribute('aria-label'),
        rows: [...section.querySelectorAll('li')].map((li) => li.textContent),
      })),
    unmount: () => act(() => root.unmount()),
  }
}

test('each state gets its own heading, in the order ready, sign-in needed, installed, not installed', async () => {
  const statuses = {
    ...all('unavailable'),
    'claude-code': 'ready',
    codex: 'signed-out',
    grok: 'found',
    opencode: 'missing',
    pi: 'checking',
  } as RuntimeStatuses
  const list = await render(statuses)

  try {
    const sections = list.sections()

    assert.deepEqual(
      sections.map((each) => each.title),
      ['Ready to use', 'Installed, sign in needed', 'Installed', 'Not installed', null],
    )
    assert.deepEqual(sections[0]?.rows, ['claude-code:ready'])
    assert.deepEqual(sections[1]?.rows, ['codex:signed-out'])
    assert.deepEqual(sections[2]?.rows, ['grok:found'])
    assert.deepEqual(sections[3]?.rows, ['opencode:missing'])
  } finally {
    await list.unmount()
  }
})

test('runtimes not yet checked or not checkable sit under no heading, labelled Runtimes', async () => {
  const list = await render({ ...all('ready'), pi: 'checking', hermes: 'unavailable' })

  try {
    const last = list.sections().at(-1)

    assert.equal(last?.title, null)
    assert.equal(last?.label, 'Runtimes')
    assert.deepEqual(last?.rows, ['hermes:unavailable', 'pi:checking'])
  } finally {
    await list.unmount()
  }
})

test('a state nothing is in leaves its heading out', async () => {
  const list = await render(all('ready'))

  try {
    assert.deepEqual(
      list.sections().map((each) => each.title),
      ['Ready to use'],
    )
  } finally {
    await list.unmount()
  }
})

test('a not installed runtime gets the Install row, the others the ordinary one', async () => {
  const list = await render({ ...all('ready'), codex: 'missing' })

  try {
    const [, missing] = list.sections()

    assert.deepEqual(missing?.rows, ['codex:missing'])
    assert.equal(list.text().includes('codex:ready'), false)
  } finally {
    await list.unmount()
  }
})

test('a runtime Nuphos has no installer for is left out of Not installed', async () => {
  const noInstaller = LOCAL_AGENT_PROVIDERS.filter((provider) => !AGENT_INSTALL[provider])

  assert.ok(noInstaller.length > 0, 'at least one runtime has no installer to leave out')
  const list = await render(all('missing'))

  try {
    const listed = list.sections().flatMap((each) => each.rows)

    for (const provider of noInstaller) assert.ok(!listed.includes(`${provider}:missing`), provider)
    assert.ok(listed.includes('claude-code:missing'))
  } finally {
    await list.unmount()
  }
})
