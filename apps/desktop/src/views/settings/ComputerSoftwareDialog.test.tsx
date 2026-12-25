import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeUpdateStatus } from '../../types/runtime-update'
import type { ReactNode } from 'react'

mock.module('../../components/ui/menu', () => ({
  MenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
    createElement('div', { role: 'menuitem', onClick }, children),
}))
mock.module('../../components/Modal', () => ({
  Modal: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? createElement('div', { 'data-modal': true }, children) : null,
}))
mock.module('../../components/ConfirmDialog', () => ({
  ConfirmDialog: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) =>
    open ? createElement('button', { 'data-confirm': true, onClick: onConfirm }) : null,
}))

const { useBoxSoftware } = await import('./useBoxSoftware')
const { useComputerSoftware } = await import('./useComputerSoftware')

const status = (
  claude: NonNullable<RuntimeUpdateStatus['agents']>[number],
): RuntimeUpdateStatus => ({
  state: 'current',
  currentVersion: '0.41.5',
  latestVersion: '0.41.5',
  releaseUrl: 'https://example.com',
  agents: [claude],
  targets: ['claude-code'],
})
const OLD = { provider: 'claude-code', currentVersion: '2.1.353', latestVersion: '2.1.358' }

test('updates only Claude Code on a Box whose Nuphos is current, then clears the mark', async () => {
  const dom = new Window()
  const requests: unknown[][] = []
  let report = status(OLD)
  let ended = 0
  let tick = () => {}

  Object.assign(dom, {
    api: {
      atlasGetRuntimeInstanceStatus: async () => ({ runtimeUpdate: report }),
      atlasRequestRuntimeUpdate: async (...args: unknown[]) => {
        requests.push(args)
        report = status({ ...OLD, updating: true })
      },
    },
  })
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
    // The poll, run by hand.
    setInterval: (run: () => void) => {
      tick = run

      return 0
    },
    clearInterval: () => {
      tick = () => {}
    },
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })

  function Row() {
    const software = useComputerSoftware({
      teamId: 'team',
      label: 'Box',
      runtimeId: 'agent',
      software: useBoxSoftware('team', 'agent'),
      onUpdated: () => {
        ended += 1
      },
    })

    return createElement(
      'div',
      { 'data-outdated': software.outdated, 'data-updating': software.updating },
      software.menuItem,
      software.dialog,
    )
  }

  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const find = (selector: string) =>
    container.querySelector(selector) as unknown as HTMLElement | null
  const state = () => ({
    outdated: find('[data-outdated]')?.dataset.outdated,
    updating: find('[data-outdated]')?.dataset.updating,
  })

  await act(async () => root.render(createElement(Row)))
  assert.deepEqual(state(), { outdated: 'true', updating: 'false' })

  await act(async () => find('[role="menuitem"]')?.click())
  // Nuphos is current, so Claude Code's is the only Update.
  assert.equal(container.querySelectorAll('[data-modal] button').length, 1)

  await act(async () => find('[data-modal] button')?.click())
  assert.deepEqual(requests, [], 'nothing restarts before the confirmation')
  await act(async () => find('[data-confirm]')?.click())
  assert.deepEqual(requests, [['team', 'agent', 'claude-code']])
  assert.deepEqual(state(), { outdated: 'true', updating: 'true' })
  assert.equal(ended, 0)

  report = status({ ...OLD, currentVersion: '2.1.358' })
  await act(async () => tick())
  assert.deepEqual(state(), { outdated: 'false', updating: 'false' })
  assert.equal(ended, 1)
  await act(async () => root.unmount())
})
