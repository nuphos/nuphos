import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const CHANGED = 'personal-credentials:changed'
// Whether the browser sign-in starts, and the Google accounts the member has connected.
let starts = true
let signIns = 0
let own: { provider: string; login: string }[] = []
const updates: Record<string, unknown>[] = []

mock.module('../../api', () => ({
  api: {
    agentGetCredentialOptions: async () => ({ personalCredentials: own }),
    // The Bot starts with no own accounts selected.
    agentGetConversation: async () => ({ credentialAccess: { personalCredentialIds: [] } }),
    agentUpdateConversationCredentials: async ({
      credentialAccess,
    }: {
      credentialAccess: Record<string, unknown>
    }) => {
      updates.push(credentialAccess)
    },
  },
}))
mock.module('../../views/settings/personalCredentials', () => ({
  PERSONAL_CREDENTIALS_CHANGED: CHANGED,
  connectPersonalCredential: async () => {
    signIns++

    return starts
  },
}))
mock.module('../ui/toast', () => ({ toast: { apiError: () => null } }))
for (const name of ['Asana', 'Github', 'Jira', 'Linear', 'Plaud', 'Sentry', 'Trello'])
  mock.module(`../../views/Bind${name}Dialog`, () => ({ [`Bind${name}Dialog`]: () => null }))

const { createRoot } = await import('react-dom/client')
const { OnboardingConnectorActions } = await import('./OnboardingConnectorActions')

async function mountGmail(channelId: string, picks = ['Gmail']) {
  dom.localStorage.setItem(`nuphos.onboardingConnectors.${channelId}`, JSON.stringify(picks))
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(OnboardingConnectorActions, {
        teamId: 'team',
        channelId,
        bot: 'bot',
        send: () => null,
      }),
    ),
  )
  const button = () => container.querySelector('button') as unknown as HTMLButtonElement
  const buttons = () => [...container.querySelectorAll('button')] as unknown as HTMLButtonElement[]

  return { button, buttons, unmount: () => act(() => root.unmount()) }
}

async function click(button: HTMLButtonElement) {
  await act(async () => {
    button.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function announce() {
  await act(async () => {
    dom.dispatchEvent(new dom.Event(CHANGED))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

test('Connect Gmail stays pending while the browser sign-in runs, then grants Gmail', async () => {
  starts = true
  signIns = 0
  own = []
  updates.length = 0
  const { button, unmount } = await mountGmail('pending')

  assert.ok(button(), 'the first chat shows a Connect button for a Gmail pick')
  assert.equal(button().textContent, 'Connect Gmail')
  await click(button())
  assert.equal(signIns, 1)
  assert.equal(button().textContent, 'Connecting…')
  assert.ok(!button().disabled, 'a sign-in left in the browser does not lock the button')
  await click(button())
  assert.equal(signIns, 2, 'pressing the pending button starts the sign-in over')
  assert.equal(button().textContent, 'Connecting…')

  own = [{ provider: 'gmail', login: 'richard@piedpiper.test' }]
  await announce()
  assert.deepEqual(updates.at(-1)?.personalCredentialIds, ['gmail'])
  assert.equal(button().textContent, 'Try Gmail')
  await unmount()
})

test('a sign-in that never opens grants nothing on a later credentials change', async () => {
  starts = false
  signIns = 0
  own = []
  updates.length = 0
  const { button, unmount } = await mountGmail('failed')

  await click(button())
  assert.equal(signIns, 1)
  assert.equal(button().textContent, 'Connect Gmail')
  assert.ok(!button().disabled, 'the button can be pressed again')

  // Gmail connected some other way, such as on the Connectors page.
  own = [{ provider: 'gmail', login: 'richard@piedpiper.test' }]
  await announce()
  assert.equal(updates.length, 0, 'the Bot is not given Gmail by a sign-in it did not start')
  assert.equal(button().textContent, 'Connect Gmail')
  await unmount()
})

test('a pending sign-in leaves the other tools usable', async () => {
  starts = true
  signIns = 0
  own = []
  updates.length = 0
  const { buttons, unmount } = await mountGmail('others', ['Gmail', 'Google Drive'])

  await click(buttons()[0])
  assert.equal(buttons()[0].textContent, 'Connecting…')
  assert.equal(buttons()[1].textContent, 'Connect Google Drive')
  assert.ok(!buttons()[1].disabled, 'another tool can still be connected')
  await click(buttons()[1])
  assert.equal(signIns, 2)

  // Only Google Drive finishes: Gmail stays pending and pressable.
  own = [{ provider: 'google-drive', login: 'richard@piedpiper.test' }]
  await announce()
  assert.deepEqual(updates.at(-1)?.personalCredentialIds, ['google-drive'])
  assert.equal(buttons()[0].textContent, 'Connecting…')
  assert.ok(!buttons()[0].disabled)
  assert.equal(buttons()[1].textContent, 'Try Google Drive')
  assert.ok(!buttons()[1].disabled, 'Try stays usable while Gmail is pending')
  await unmount()
})
