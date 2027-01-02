import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentDevice } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/AddAccountDialog.test.tsx

let devices: AgentDevice[] = []
let instances: RuntimeInstance[] = []

mock.module('./useAgentDevices', () => ({
  useAgentDevices: () => ({ list: { devices }, error: null, reload: () => {} }),
}))
mock.module('../../hooks/useRuntimeInstances', () => ({
  RUNTIME_INSTANCES_CHANGED: 'changed',
  useRuntimeInstances: () => ({ instances, loading: false }),
}))
mock.module('../../hooks/useThisComputer', () => ({
  useThisComputer: () => ({ userId: 'u1', deviceId: 'here' }),
}))
mock.module('./useComputerOwner', () => ({ useComputerOwner: () => null }))
mock.module('./boxPaywallStore', () => ({ openBoxPaywall: () => false }))
mock.module('./AddAgentDialog', () => ({ AddAgentDialog: () => 'Add computer' }))
mock.module('./CustomAgentDialog', () => ({ CustomAgentDialog: () => null }))
mock.module('./RuntimeLoginDialog', () => ({
  RuntimeLoginDialog: ({ instance }: { instance: RuntimeInstance }) => `sign in ${instance.id}`,
}))
// The second step is `BoxAgentSetup`'s own test; here only what it is handed matters.
mock.module('./BoxAgentSetup', () => ({
  BoxAgentSetup: (props: {
    picker: ReactNode
    blocked: boolean
    device: AgentDevice
    onStart: () => void
    onHandoff?: () => void
  }) =>
    createElement(
      'div',
      { 'data-device': props.device.deviceId, 'data-blocked': String(props.blocked) },
      props.picker,
      createElement(
        'button',
        {
          id: 'continue',
          onClick: () => {
            props.onStart()
            props.onHandoff?.()
          },
        },
        'Continue',
      ),
    ),
}))

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { AddAccountDialog } = await import('./AddAccountDialog')

const computer = (deviceId: string, over: Partial<AgentDevice> = {}) =>
  ({
    deviceId,
    ownerUserId: 'u1',
    label: deviceId,
    platform: 'darwin',
    online: true,
    access: 'owner',
    ...over,
  }) as AgentDevice

const agent = (id: string, deviceId: string, provider: string, signedIn: boolean) =>
  ({
    id,
    provider,
    kind: 'local',
    local: { deviceId, signedIn },
  }) as unknown as RuntimeInstance

async function open(deviceId?: string, onAdded?: (runtimeId: string) => void) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  // A new callback each time, so React renders the dialog again as a poll does.
  const render = () =>
    act(async () =>
      root.render(
        createElement(AddAccountDialog, { teamId: 't1', deviceId, onClose: () => {}, onAdded }),
      ),
    )

  await render()
  const buttons = () => [...container.querySelectorAll('button')]

  return {
    refresh: render,
    text: () => container.textContent ?? '',
    step: () => container.querySelector<HTMLElement>('[data-device]')!.dataset,
    press: async (name: string) => {
      const button = buttons().find((next) => next.textContent?.startsWith(name))

      assert.ok(button, `no button ${name}`)
      await act(async () => button.click())
    },
    offers: (name: string) => buttons().some((next) => next.textContent?.startsWith(name)),
    close: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

test('a team with no computer gets Add computer instead', async () => {
  devices = []
  instances = []
  const view = await open()

  assert.equal(view.text(), 'Add computer')
  await view.close()
})

test('the computer it was opened from is chosen, else this one, else a running one', async () => {
  devices = [computer('away', { online: false }), computer('other'), computer('here')]
  instances = []
  for (const [from, chosen] of [
    ['other', 'other'],
    [undefined, 'here'],
  ] as const) {
    const view = await open(from)

    assert.equal(view.step().device, chosen)
    assert.equal(view.step().blocked, 'false')
    await view.close()
  }
  devices = [computer('away', { online: false })]
  const view = await open()

  assert.equal(view.step().blocked, 'true')
  assert.match(view.text(), /Offline · open Nuphos on it/)
  await view.close()
})

test('an out-of-date computer says so and still takes an account', async () => {
  devices = [computer('old', { outdated: 'cli' })]
  instances = []
  const view = await open('old')

  assert.equal(view.step().blocked, 'false')
  assert.match(view.text(), /Nuphos on this computer is out of date/)
  await view.close()

  // Offline is what stops it, so that is what it says.
  devices = [computer('old', { outdated: 'cli', online: false })]
  const off = await open('old')

  assert.match(off.text(), /Offline · open Nuphos on it/)
  assert.doesNotMatch(off.text(), /out of date/)
  await off.close()
})

test('a signed-out account is signed in rather than added again; a signed-in one gets another', async () => {
  devices = [computer('here')]
  instances = [agent('out', 'here', 'claude-code', false), agent('in', 'here', 'codex', true)]
  const view = await open()

  assert.match(view.text(), /Claude Code on here is signed out/)
  await view.press('Codex')
  assert.match(view.text(), /here already has a Codex account/)
  await view.press('Claude Code')
  await view.press('Continue')
  assert.equal(view.text(), 'sign in out')
  await view.close()
})

test('of two signed-out accounts of one CLI, the chosen one is signed in', async () => {
  devices = [computer('here')]
  instances = [
    agent('first', 'here', 'claude-code', false),
    agent('second', 'here', 'claude-code', false),
  ].map((next) => ({ ...next, label: next.id, local: { ...next.local, agentLabel: next.id } }))
  const view = await open('here')

  await view.press('second')
  await view.press('Continue')
  assert.equal(view.text(), 'sign in second')
  await view.close()
})

test('what was chosen at Continue holds while the lists change under it', async () => {
  devices = [computer('here'), computer('other')]
  instances = [agent('out', 'other', 'claude-code', false)]
  const view = await open('other')

  await view.press('Continue')
  // The catalog reports the sign-in first, then the computer leaves the list, then all do.
  instances = [agent('out', 'other', 'claude-code', true)]
  await view.refresh()
  assert.equal(view.text(), 'sign in out')
  devices = []
  await view.refresh()
  assert.equal(view.text(), 'sign in out')
  await view.close()
})

test('a computer being set up stays chosen when it leaves the list', async () => {
  devices = [computer('here'), computer('other')]
  instances = []
  const view = await open('other')

  await view.press('Continue')
  for (const next of [[computer('here')], []]) {
    devices = next
    await view.refresh()
    assert.equal(view.step().device, 'other')
  }
  await view.close()
})

test('a Windows computer is not offered a runtime that runs on macOS and Linux only', async () => {
  instances = []
  for (const [platform, offered] of [
    ['win32', false],
    ['linux', true],
  ] as const) {
    devices = [computer('here', { platform })]
    const view = await open()

    await view.press('More runtimes')
    for (const name of ['Cursor', 'CodeBuddy', 'MiniMax Code', 'GitHub Copilot'])
      assert.equal(view.offers(name), offered, `${name} on ${platform}`)
    assert.ok(view.offers('Codex'))
    await view.close()
  }
})

test('Custom ACP is offered to the owner, elsewhere only while the computer has none', async () => {
  const offered = async (device: AgentDevice, agents: RuntimeInstance[] = []) => {
    devices = [device]
    instances = agents
    const view = await open()

    await view.press('More runtimes')
    const result = view.offers('Custom ACP')

    await view.close()

    return result
  }
  const own = [agent('c', 'box', 'custom', true)]

  assert.ok(await offered(computer('here'), [agent('c', 'here', 'custom', true)]))
  assert.ok(await offered(computer('box')))
  assert.ok(!(await offered(computer('box'), own)))
  for (const access of ['use', 'manage'] as const)
    assert.ok(!(await offered(computer('box', { access }))), `Offered with ${access} access`)
})
