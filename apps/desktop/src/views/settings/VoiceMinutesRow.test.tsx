import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { VoiceUsage } from '../../types/voice-call'

const opened: string[] = []

mock.module('../../app/workspace/openInApp', () => ({
  openInApp: (href: string) => opened.push(href),
}))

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

const { VoiceMinutes } = await import('./VoiceMinutesRow')
const { createRoot } = await import('react-dom/client')

const usage = (over: Partial<VoiceUsage>): VoiceUsage => ({
  available: true,
  subscribed: true,
  usedSeconds: 6 * 60,
  limitSeconds: 20 * 60,
  resetsAt: '2027-01-01T00:00:00.000Z',
  billingUrl: 'https://billing.example.com',
  ...over,
})

/** The row's text, its bar's fill and its buttons, after clicking the first of them. */
async function render(over: Partial<VoiceUsage>, isAdmin = true) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() =>
      root.render(createElement(VoiceMinutes, { teamId: 'team-1', usage: usage(over), isAdmin })),
    )
    const buttons = [...container.querySelectorAll('button')]

    await act(() => (buttons[0] as unknown as HTMLElement | undefined)?.click())

    return {
      text: container.textContent ?? '',
      fill: (container.querySelector('[role="progressbar"] > *') as unknown as HTMLElement | null)
        ?.style.width,
      buttons: buttons.map((button) => button.textContent),
      title: (container.firstElementChild as unknown as HTMLElement).title,
    }
  } finally {
    await act(() => root.unmount())
  }
}

test('shows minutes used of the limit, a bar of what is left and the UTC reset date', async () => {
  const row = await render({})

  assert.match(row.text, /6 \/ 20 min/)
  assert.match(row.text, /Resets Jan 1/)
  assert.equal(row.fill, '70%')
  assert.deepEqual(row.buttons, [])
})

test('running low offers an administrator Manage plan, opening Billing settings', async () => {
  opened.length = 0
  const row = await render({ usedSeconds: 17 * 60 })

  assert.match(row.text, /17 \/ 20 min/)
  assert.deepEqual(row.buttons, ['Manage plan'])
  assert.deepEqual(opened, ['/teams/team-1/settings/billing'])
})

test('used up reads Limit over an empty bar; a member is told who changes the plan', async () => {
  const admin = await render({ usedSeconds: 20 * 60 })
  const member = await render({ usedSeconds: 20 * 60 }, false)

  assert.match(admin.text, /Limit/)
  assert.equal(admin.fill, '0%')
  assert.deepEqual(admin.buttons, ['Change plan'])
  assert.deepEqual(member.buttons, [])
  assert.equal(member.title, 'Only team administrators can change the plan.')
})

test('with no monthly limit, shows only the minutes used', async () => {
  const row = await render({ limitSeconds: null })

  assert.match(row.text, /No monthly limit/)
  assert.match(row.text, /6 min used/)
  assert.equal(row.fill, undefined)
})

test('without a subscription the row stays, with Subscribe for an administrator', async () => {
  const admin = await render({ subscribed: false, usedSeconds: 0, limitSeconds: 0 })
  const member = await render({ subscribed: false, usedSeconds: 0, limitSeconds: 0 }, false)

  assert.match(admin.text, /Needs a subscription/)
  assert.deepEqual(admin.buttons, ['Subscribe'])
  assert.deepEqual(member.buttons, [])
  assert.equal(member.title, 'Ask a team administrator to subscribe.')
})

test('a server without billing offers no plan action', async () => {
  for (const isAdmin of [true, false]) {
    const row = await render({ usedSeconds: 20 * 60, billingUrl: null }, isAdmin)

    assert.deepEqual(row.buttons, [])
    assert.equal(row.title, '')
  }
})
