import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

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

const TEAM = 'team-pied-piper'
const RUNTIME = { runtimeId: 'opencode@box-1', agentRuntime: 'opencode' }

let teams = 0
let runtimes = 0
const bots: { teamId: string; runtimeId: string; name: string }[] = []
let botResults: (() => Promise<string>)[] = []

mock.module('./claimComputer', () => ({
  resolveOwnTeam: async () => {
    teams += 1

    return TEAM
  },
  starterRuntime: async () => {
    runtimes += 1

    return RUNTIME
  },
}))
mock.module('./createStarterBot', () => ({
  defaultBotName: () => 'Frida',
  createStarterBot: (bot: { teamId: string; runtime: typeof RUNTIME; name: string }) => {
    bots.push({ teamId: bot.teamId, runtimeId: bot.runtime.runtimeId, name: bot.name })

    return (botResults.shift() ?? (async () => 'chat-richard'))()
  },
}))
mock.module('./sequence', () => ({ useSequence: () => ({ revealed: true, takeOver: () => {} }) }))
mock.module('./TourLayout', () => ({
  TourLayout: (props: { title: ReactNode; note?: ReactNode; actions: ReactNode; art: ReactNode }) =>
    createElement('section', null, props.title, props.art, props.note, props.actions),
}))
mock.module('./ClaimParts', () => ({ FacePicker: () => null }))

const { FirstBotPage } = await import('./FirstBotPage')
const { createRoot } = await import('react-dom/client')

async function render() {
  const finished: [string, string][] = []
  let started = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(FirstBotPage, {
        picks: [],
        onCreateWorkspace: async () => assert.fail('resolveOwnTeam is mocked'),
        onStarted: () => {
          started += 1
        },
        onFinish: (teamId: string, channelId: string) => finished.push([teamId, channelId]),
      }),
    ),
  )
  const submit = () => {
    const form = container.querySelector('form')!

    form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
  }

  return {
    finished,
    started: () => started,
    text: () => container.textContent ?? '',
    button: () => container.querySelector('button[type="submit"]') as unknown as HTMLButtonElement,
    submit: () => act(async () => submit()),
    unmount: () => act(() => root.unmount()),
  }
}

function reset() {
  teams = 0
  runtimes = 0
  bots.length = 0
  botResults = []
}

test('Create makes one Bot with the suggested name and opens its chat', async () => {
  reset()
  const page = await render()

  try {
    assert.equal(page.button().textContent, 'Create')
    await page.submit()
    assert.deepEqual(bots, [{ teamId: TEAM, runtimeId: RUNTIME.runtimeId, name: 'Frida' }])
    assert.deepEqual(page.finished, [[TEAM, 'chat-richard']])
    assert.equal(page.started(), 1)
  } finally {
    await page.unmount()
  }
})

test('a failed setup offers Retry, which reuses the team and runtime and finishes once', async () => {
  reset()
  botResults = [
    async () => {
      throw new Error('Timed out')
    },
  ]
  const page = await render()

  try {
    await page.submit()
    assert.match(page.text(), /Could not finish setting up the Bot\. Retry to continue\./)
    assert.equal(page.button().textContent, 'Retry')
    assert.equal(page.button().disabled, false)
    assert.deepEqual(page.finished, [])

    await page.submit()
    assert.deepEqual([teams, runtimes], [1, 1], 'Retry does not look for a team or runtime again')
    assert.equal(bots.length, 2, 'the second try goes back to createStarterBot, which dedupes')
    assert.equal(bots[1]?.runtimeId, bots[0]?.runtimeId, 'on the same runtime')
    assert.deepEqual(page.finished, [[TEAM, 'chat-richard']])
    assert.doesNotMatch(page.text(), /Could not finish/)
  } finally {
    await page.unmount()
  }
})

test('pressing Create again while it is setting up starts nothing more', async () => {
  reset()
  let finish = (_chat: string) => {}

  botResults = [
    () =>
      new Promise<string>((resolve) => {
        finish = resolve
      }),
  ]
  const page = await render()

  try {
    await page.submit()
    assert.equal(page.button().textContent, 'Setting up your Bot…')
    assert.equal(page.button().disabled, true)
    await page.submit()
    await page.submit()
    assert.equal(bots.length, 1)
    await act(async () => finish('chat-richard'))
    assert.deepEqual(page.finished, [[TEAM, 'chat-richard']])
  } finally {
    await page.unmount()
  }
})

test('leaving the page while it sets up does not finish onboarding', async () => {
  reset()
  let finish = (_chat: string) => {}

  botResults = [
    () =>
      new Promise<string>((resolve) => {
        finish = resolve
      }),
  ]
  const page = await render()

  await page.submit()
  await page.unmount()
  await act(async () => finish('chat-richard'))
  assert.deepEqual(page.finished, [])
})
