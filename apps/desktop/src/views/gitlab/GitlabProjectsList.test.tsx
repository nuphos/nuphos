import assert from 'node:assert/strict'

import { afterEach, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { GitlabBinding } from '../../types'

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
const { ProjectsList } = await import('./GitlabProjectsList')

const text = () => dom.document.body.textContent ?? ''
const noop = () => {
  // Callbacks these tests do not look at.
}

let unmount = noop

afterEach(() => {
  act(() => unmount())
  dom.document.body.innerHTML = ''
})

async function showFailure(failure: Error) {
  Reflect.set(dom, 'api', { atlasListGitlabProjects: () => Promise.reject(failure) })
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  unmount = () => root.unmount()
  await act(async () => {
    root.render(
      createElement(ProjectsList, {
        teamId: 'team',
        binding: { id: 'binding' } as GitlabBinding,
        filter: '',
        refreshKey: 0,
        onCount: noop,
        onSelect: noop,
      }),
    )
  })
}

test('a refused GitLab project list shows only the message from the server', async () => {
  await showFailure(
    new Error(
      `Error invoking remote method 'atlas:listGitlabProjects': Error: __ATLAS_API_ERROR__{"message":"Not allowed here","code":"forbidden"}`,
    ),
  )

  assert.equal(text(), 'Not allowed here')
})

test('a GitLab project list failure without a message keeps the generic text', async () => {
  await showFailure(Object.assign(new Error('cleared'), { message: '' }))

  assert.equal(text(), 'Failed to load projects.')
})
