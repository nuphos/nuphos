import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { TeamKeyRecipient, TeamKeyStatus } from '../../types/vault'

// Run with: cd apps/desktop && bun test src/views/settings/EncryptionSection.test.tsx

// The locale is read in English before the window exists; the window is set before base-ui
// loads, as it reads the DOM globals when imported.
await import('../../i18n')
const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  MutationObserver: dom.MutationObserver,
  ResizeObserver: dom.ResizeObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const CODE = '0410-6105-0R3G-G28A-1C60-T3GF-208H-44RM'
const calls: unknown[][] = []
const mine = { id: 'v-mac', name: 'My Mac', state: 'enrolled' as const, fingerprint: 'FP-MAC' }
const recipient = (over: Partial<TeamKeyRecipient>): TeamKeyRecipient => ({
  id: 'mac',
  userId: 'u1',
  name: 'My Mac',
  kind: 'device',
  state: 'approved',
  fingerprint: 'FP-MAC',
  keeps: true,
  ...over,
})
const hiro = recipient({
  id: 'hiro',
  userId: 'u2',
  name: 'Hiro Air',
  state: 'pending',
  fingerprint: 'FP-HIRO',
  keeps: false,
})
let status: TeamKeyStatus
let offline = false
const did =
  (name: string, result?: unknown) =>
  (...args: unknown[]) => {
    calls.push([name, ...args])

    return Promise.resolve(result)
  }

const real = await import('../../api')

await mock.module('../../api', () => ({
  ...real,
  api: {
    vaultStatus: () => Promise.resolve({ thisDeviceId: 'v-mac', devices: [mine] }),
    vaultTeamStatus: () =>
      offline ? Promise.reject(new Error('offline')) : Promise.resolve(status),
    vaultTeamJoin: did('join'),
    vaultTeamApprove: did('approve'),
    vaultTeamApproveWithCode: did('approveWithCode'),
    vaultTeamRotate: did('rotate'),
    vaultTeamRemove: did('remove'),
    vaultTeamSetRecovery: did('setRecovery', CODE),
    vaultTeamVerifyRecovery: did('verify'),
    atlasListTeamMembers: () => Promise.resolve([]),
  },
}))
const { EncryptionSection } = await import('./EncryptionSection')

async function show(role: 'ADMINISTRATOR' | 'MEMBER', over: Partial<TeamKeyStatus>) {
  calls.length = 0
  status = {
    thisRecipientId: 'mac',
    code: null,
    holds: true,
    version: 1,
    unlinked: false,
    rotationRequired: false,
    backup: { recoveryVerifiedAt: null, personalDevices: 1, satisfied: false },
    recipients: [recipient({})],
    ...over,
  }
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.replaceChildren(container)
  const root = createRoot(container as unknown as HTMLElement)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)))

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(EncryptionSection, { team: { id: 't1', name: 'Acme', role }, userId: 'u1' }),
      ),
    ),
  )
  await settle()
  const text = () => dom.document.body.textContent
  const button = (label: string) =>
    [...dom.document.body.querySelectorAll('button')].findLast(
      (b) => b.textContent.trim() === label,
    )
  const click = async (label: string) => {
    const found = button(label)

    assert.ok(found, `a ${label} button`)
    await act(() => found.click())
    await settle()
  }
  const type = async (index: number, value: string) => {
    const input = dom.document.body.querySelectorAll('input:not([type=checkbox])')[index]

    assert.ok(input, `text field ${String(index)}`)
    await act(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        value,
      )
      input.dispatchEvent(new dom.Event('input', { bubbles: true }))
    })
  }
  const refetch = async () => {
    await act(() => client.refetchQueries())
    await settle()
  }
  const close = async () => {
    await act(() => root.unmount())
    client.clear()
  }

  return { text, button, click, type, refetch, close }
}

test('an administrator makes the key, then must type the code back before Finish', async () => {
  const page = await show('ADMINISTRATOR', {
    thisRecipientId: null,
    holds: false,
    version: null,
    recipients: [],
  })

  await page.click('Create team key')
  assert.deepEqual(calls, [
    ['rotate', 't1'],
    ['setRecovery', 't1'],
  ])
  for (const group of CODE.split('-')) assert.ok(page.text().includes(group), group)
  assert.equal(page.button('Finish')?.disabled, true)
  await page.type(0, '0r3g')
  await page.type(1, 'T3GX')
  assert.equal(page.button('Finish')?.disabled, true)
  await page.type(1, 't3-gf')
  assert.equal(page.button('Finish')?.disabled, false)
  await page.click('Finish')
  assert.deepEqual(calls.at(-1), ['verify', 't1', CODE])
  assert.equal(page.button('Finish'), undefined)
  await page.close()
})

test('a read that fails later keeps the recovery code on screen', async () => {
  const page = await show('ADMINISTRATOR', {})

  await page.click('Create recovery code')
  offline = true
  await page.refetch()
  offline = false
  for (const group of CODE.split('-')) assert.ok(page.text().includes(group), group)
  await page.close()
})

test('a request is approved with the code its device shows', async () => {
  const page = await show('ADMINISTRATOR', { recipients: [recipient({}), hiro] })

  await page.click('Approve…')
  assert.equal(page.button('Approve')?.disabled, true)
  await page.type(0, 'ABCD-1234')
  await page.click('Approve')
  assert.deepEqual(calls, [['approve', 't1', 'hiro', 'ABCD-1234']])
  await page.close()
})

test('a computer without a screen is approved with the code a command shows there', async () => {
  const page = await show('ADMINISTRATOR', {
    recipients: [recipient({}), { ...hiro, kind: 'computer' }],
  })

  await page.click('Approve…')
  assert.match(page.text(), /nuphos vault team code --team t1 --user u2/)
  await page.close()

  const device = await show('ADMINISTRATOR', { recipients: [recipient({}), hiro] })

  await device.click('Approve…')
  assert.doesNotMatch(device.text(), /nuphos vault team code/)
  await device.close()
})

test('a waiting device shows its own code', async () => {
  const page = await show('MEMBER', {
    holds: false,
    code: 'WAIT-C0DE',
    recipients: [recipient({ state: 'pending' })],
  })

  assert.match(page.text(), /WAIT-C0DE/)
  await page.close()
})

test('a new version names who gets it and who asks again', async () => {
  const other = { ...hiro, state: 'approved' as const }
  const page = await show('ADMINISTRATOR', {
    holds: false,
    unlinked: true,
    recipients: [recipient({ keeps: false }), other],
  })

  await page.click('Rotate key')
  assert.match(page.text(), /These get it:My Mac.*These do not.*Hiro Air/)
  assert.deepEqual(calls, [])
  await page.click('Rotate key')
  assert.deepEqual(calls, [['rotate', 't1']])
  await page.close()
  const member = await show('MEMBER', { holds: false, unlinked: true })

  assert.equal(member.button('Rotate key'), undefined)
  assert.match(member.text(), /A team administrator makes it/)
  await member.close()
})

test('a member neither approves, declines nor removes for others, and sees no backup', async () => {
  const page = await show('MEMBER', { recipients: [recipient({}), hiro] })

  assert.match(page.text(), /Hiro Air/)
  for (const label of ['Approve…', 'Decline', 'Create recovery code'])
    assert.equal(page.button(label), undefined, label)
  assert.ok(page.button('Remove'), 'their own device can go')
  await page.close()
})

test('a vault device that never asked can ask, and is matched by its fingerprint', async () => {
  const page = await show('MEMBER', {
    thisRecipientId: null,
    holds: false,
    recipients: [recipient({ id: 'other', userId: 'u2', name: 'Other', fingerprint: 'FP-X' })],
  })

  await page.click('Request access')
  assert.deepEqual(calls, [['join', 't1', 'v-mac']])
  await page.close()
  const asked = await show('MEMBER', {})

  assert.equal(asked.button('Request access'), undefined)
  await asked.close()
})

test('only an administrator with a recovery code set can let this computer in by code', async () => {
  const waiting = {
    holds: false,
    recipients: [
      recipient({ state: 'pending' }),
      recipient({ id: 'r', userId: '', kind: 'recovery', name: 'Recovery', fingerprint: 'FP-R' }),
    ],
  }
  const member = await show('MEMBER', waiting)

  assert.equal(member.button('Use recovery code…'), undefined)
  await member.close()
  const page = await show('ADMINISTRATOR', waiting)

  await page.click('Use recovery code…')
  await page.type(0, CODE)
  await act(() => page.button('Continue')?.click())
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)))
  assert.deepEqual(calls, [['approveWithCode', 't1', CODE]])
  await page.close()
})

test('removing the only holder without a confirmed code warns that the key is lost', async () => {
  const page = await show('ADMINISTRATOR', {})

  await page.click('Remove')
  assert.match(page.text(), /nobody can open the team key again/)
  await page.close()
  const two = await show('ADMINISTRATOR', {
    rotationRequired: true,
    recipients: [recipient({}), { ...hiro, state: 'approved' }],
  })

  await two.click('Remove')
  assert.doesNotMatch(two.text(), /nobody can open/)
  await two.click('Cancel')
  await two.close()
})
