import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useRef, useState } from 'react'

import type { ConnectCardContextValue } from './connectCardContext'
import type { DecisionAnswer as RecordedAnswer } from './decisionAnswers'
import type { CardAnswerState } from './replyTarget'
import type { DecisionAnswer } from '../../../api/agent-chat-types'
import type { DesktopPhase } from '../../../lib/desktopConnection'
import type { ReactNode } from 'react'

// The live view, as the card drives it: which stream it opened, and who holds the desktop.
const streams: { id?: string; sessionId?: string; display: number }[] = []
const holds: boolean[] = []
let phase: DesktopPhase = { kind: 'connected' }

mock.module('../../../views/useLiveDesktop', () => ({
  useLiveDesktop: (id: string | undefined, target: { sessionId?: string; display: number }) => {
    const host = useRef<HTMLDivElement>(null)
    const [holding, setHolding] = useState(false)

    streams.push({ id, sessionId: target.sessionId, display: target.display })

    return {
      host,
      phase,
      holding,
      hold: (next: boolean) => {
        holds.push(next)
        setHolding(next)
      },
      retry: () => {},
    }
  },
}))
// The ids this window's machine runs Nuphos as.
let here: string[] | undefined

mock.module('../../../hooks/useLocalRuntimeState', () => ({
  useLocalRuntimeState: () =>
    here ? { userId: 'me', deviceId: here[0], machineDeviceIds: here } : null,
}))
mock.module('../MessageResponse', () => ({
  MessageResponse: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))

const { stableDeviceId } = await import('../../../../electron/main/device-identity-core')
const { ComputerCard } = await import('./ComputerCard')
const { CardConversationContext, ConnectCardContext } = await import('./connectCardContext')
const { DecisionAnswersContext } = await import('./decisionAnswers')

function setUpDom(resizeObserver?: typeof ResizeObserver) {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    ResizeObserver: resizeObserver ?? dom.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  }

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })

  return dom
}

const desktop = { deviceId: 'box-1', display: 2, title: 'Studio Box' }
const noop = () => null

async function renderCard(
  recorded?: RecordedAnswer,
  state: CardAnswerState = 'open',
  shown = desktop,
  options: { area?: boolean; resizeObserver?: typeof ResizeObserver } = {},
) {
  const dom = setUpDom(options.resizeObserver)
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')
  const card = createElement(ComputerCard, {
    toolCallId: 'call-1',
    question: 'Sign in to the staging dashboard',
    body: 'Use your own account; I will continue from there.',
    desktop: shown,
    state,
  })
  // Every view draws the area under its header with HeaderEdge, which sizes the held desktop.
  const content = options.area ? createElement('div', { className: 'header-edge' }, card) : card

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const answers: DecisionAnswer[] = []
  const ctx: ConnectCardContextValue = {
    send: () => true,
    answer: (answer) => {
      answers.push(answer)

      return true
    },
  }

  await act(() =>
    root.render(
      createElement(
        CardConversationContext.Provider,
        { value: { teamId: 'team', sessionId: 'chat', name: 'Avery' } },
        createElement(
          DecisionAnswersContext.Provider,
          { value: new Map(recorded ? [['call-1', recorded]] : []) },
          createElement(ConnectCardContext.Provider, { value: ctx }, content),
        ),
      ),
    ),
  )
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === name) as unknown as
      HTMLButtonElement | undefined
  const click = (name: string) =>
    act(() => {
      button(name)?.click()
    })

  return { container, answers, button, click, unmount: () => act(() => root.unmount()) }
}

test('the card shows the desktop live, takes it over full screen, and hands it back with I’m done', async () => {
  streams.length = 0
  holds.length = 0
  phase = { kind: 'connected' }
  const card = await renderCard()

  // The conversation's own display, live; never a picture.
  assert.deepEqual(streams.at(-1), {
    id: streams.at(-1)?.id,
    sessionId: 'chat',
    display: 2,
  })
  assert.match(streams.at(-1)?.id ?? '', /^computer:call-1:/)
  assert.equal(card.container.querySelector('img'), null)
  assert.match(card.container.textContent ?? '', /Computer · Studio Box/)
  assert.match(card.container.textContent ?? '', /Live/)
  assert.match(
    card.container.textContent ?? '',
    /You sign in on Studio Box, and it stays signed in there\./,
  )
  assert.ok(card.button('Take over') && card.button('I’m done') && card.button('Skip'))

  await card.click('Take over')
  assert.deepEqual(holds, [true])
  assert.match(card.container.textContent ?? '', /You’re in control/)
  assert.match(card.container.textContent ?? '', /hand it back to Avery\./)
  assert.ok(card.container.querySelector('.fixed'))

  // The full-screen toolbar's I'm done: back to the agent, and the card is answered.
  const toolbarDone = [...card.container.querySelectorAll('.fixed button')].find(
    (b) => b.textContent === 'I’m done',
  ) as unknown as HTMLButtonElement

  await act(() => {
    toolbarDone.click()
  })
  assert.deepEqual(holds, [true, false])
  assert.deepEqual(card.answers, [{ choices: ["I'm done"] }])
  // Handed back here: the live view stays.
  assert.match(streams.at(-1)?.id ?? '', /^computer:call-1:/)
  assert.equal(card.container.querySelector('.fixed'), null)
  assert.equal(card.button('Take over'), undefined)
  await card.unmount()
})

test('Skip answers the card without taking the desktop over', async () => {
  holds.length = 0
  phase = { kind: 'connected' }
  const card = await renderCard()

  await card.click('Skip')
  assert.deepEqual(card.answers, [{ choices: ['Skip'] }])
  assert.deepEqual(holds, [])
  await card.unmount()
})

test('a card answered elsewhere says who handed it back and after how long, and watches no desktop', async () => {
  streams.length = 0
  phase = { kind: 'connected' }
  const card = await renderCard(
    { option: "I'm done (handed back after 3m 5s)", by: 'Sam Rivera' },
    'closed',
  )

  // Its computer may be stopped by now: nothing here asks it for its screen.
  assert.ok(streams.length > 0 && streams.every((stream) => stream.id === undefined))
  assert.match(card.container.textContent ?? '', /Handed back by Sam Rivera after 3m 5s/)
  assert.equal(card.button('Take over'), undefined)
  assert.equal(card.button('Skip'), undefined)
  assert.doesNotMatch(card.container.textContent ?? '', /Live|You sign in/)
  await card.unmount()

  const skipped = await renderCard({ option: 'Skip', by: 'Sam Rivera' })

  assert.match(skipped.container.textContent ?? '', /Skipped\./)
  await skipped.unmount()
})

test('a card that can’t be acted on says why, offers nothing to do, and watches no desktop', async () => {
  // A stream that never opens: a screen would wait on it for good.
  phase = { kind: 'connecting' }

  for (const [state, why] of [
    ['closed', /This question is no longer open\. It was answered elsewhere or withdrawn\./],
    ['offline', /You can read this question here but not answer it\./],
  ] as const) {
    streams.length = 0
    const card = await renderCard(undefined, state)

    assert.match(card.container.textContent ?? '', why)
    // Nothing to watch: no stream to the computer, and no screen waiting for one.
    assert.ok(streams.length > 0 && streams.every((stream) => stream.id === undefined), state)
    assert.equal(card.container.querySelector('[role="status"]'), null, state)
    assert.equal(card.button('Take over'), undefined)
    assert.equal(card.button('Skip'), undefined)
    await card.unmount()
  }

  streams.length = 0
  const loading = await renderCard(undefined, 'loading')

  assert.doesNotMatch(loading.container.textContent ?? '', /no longer open|not answer it/)
  assert.ok(streams.length > 0 && streams.every((stream) => stream.id === undefined))
  await loading.unmount()
})

test('a Box that is offline shows the desktop’s own offline state, and nothing can be taken over', async () => {
  phase = { kind: 'stopped', reason: 'offline', message: 'Computer is offline.' }
  const card = await renderCard()

  assert.match(card.container.textContent ?? '', /Computer is offline\./)
  assert.ok(card.button('Resume'))
  assert.equal(card.button('Take over')?.disabled, true)
  await card.unmount()
})

test('a desktop handed back reads in the conversation as who took it over, and for how long', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const { AnsweredNotice } = await import('./AnsweredNotice')
  const { AskedCardsContext } = await import('./decisionAnswers')
  const container = dom.document.createElement('div')
  const root = createRoot(container as unknown as HTMLElement)
  const asked = {
    toolCallId: 'call-1',
    input: { category: 'computer', question: 'Sign in to the staging dashboard' },
    output: { desktop },
  }

  await act(() =>
    root.render(
      createElement(
        AskedCardsContext.Provider,
        { value: new Map([['req-1', asked]]) },
        createElement(AnsweredNotice, {
          notice: {
            requestId: 'req-1',
            answeredBy: 'Sam Rivera',
            question: 'Sign in to the staging dashboard',
            options: ["I'm done", 'Skip'],
            answers: [
              {
                question: 'Sign in to the staging dashboard',
                answer: "I'm done (handed back after 1m 24s)",
              },
            ],
          },
          sentAt: '2026-11-24T10:00:00Z',
        }),
      ),
    ),
  )
  const line = container.querySelector('button')?.textContent ?? ''

  assert.match(line, /Sam Rivera took over Studio Box ·\s*Sign in/)
  // Only the name stands out; the takeover reads as secondary text.
  const name = [...container.querySelectorAll('button span')].find(
    (node) => node.textContent === 'Sam Rivera',
  )

  assert.match(name?.className ?? '', /font-medium/)
  assert.match(name?.parentElement?.className ?? '', /font-normal text-secondary/)
  assert.match(line, /1m 24s/)
  assert.doesNotMatch(line, /handed back after/)
  await act(() => root.unmount())
})

test('a card for the screen this window is on streams nothing, and asks for the step there', async () => {
  streams.length = 0
  holds.length = 0
  phase = { kind: 'connected' }
  here = ['mac-1']
  const card = await renderCard(undefined, 'open', {
    deviceId: 'mac-1',
    display: 0,
    title: 'My Mac',
  })

  // Streaming it would draw this window inside itself without end.
  assert.ok(streams.length > 0 && streams.every((stream) => stream.id === undefined))
  assert.match(card.container.textContent ?? '', /This step is on this computer’s screen/)
  assert.doesNotMatch(card.container.textContent ?? '', /Live/)
  assert.equal(card.button('Take over'), undefined)

  await card.click('I’m done')
  assert.deepEqual(card.answers, [{ choices: ["I'm done"] }])
  assert.deepEqual(holds, [])
  await card.unmount()

  // Once it can't be acted on, there is nothing left to do there.
  const closed = await renderCard(undefined, 'closed', {
    deviceId: 'mac-1',
    display: 0,
    title: 'My Mac',
  })

  assert.doesNotMatch(closed.container.textContent ?? '', /This step is on this computer’s screen/)
  await closed.unmount()

  // Another display on this machine, or the same display elsewhere, is still shown live.
  streams.length = 0
  const box = await renderCard(undefined, 'open', {
    deviceId: 'mac-1',
    display: 2,
    title: 'My Mac',
  })

  assert.match(streams.at(-1)?.id ?? '', /^computer:call-1:/)
  assert.ok(box.button('Take over'))
  await box.unmount()
  here = undefined
})

test('Take over fills the view under its header, not the whole window', async () => {
  holds.length = 0
  phase = { kind: 'connected' }
  const card = await renderCard(undefined, 'open', desktop, { area: true })
  const area = card.container.querySelector('.header-edge') as unknown as HTMLElement
  const view = {
    left: 256,
    top: 52,
    width: 1136,
    height: 820,
    right: 1392,
    bottom: 872,
    x: 256,
    y: 52,
    toJSON: () => ({}),
  }

  // The Inbox beside the sidebar: the area under its toolbar, not the whole window.
  Object.defineProperty(area, 'getBoundingClientRect', { configurable: true, value: () => view })
  await card.click('Take over')
  const overlay = card.container.querySelector('.fixed') as unknown as HTMLElement
  const bar = overlay.firstElementChild as unknown as HTMLElement

  assert.deepEqual(
    {
      top: overlay.style.top,
      left: overlay.style.left,
      width: overlay.style.width,
      height: overlay.style.height,
    },
    { top: '52px', left: '256px', width: '1136px', height: '820px' },
  )
  assert.notEqual(overlay.style.inset, '0px', 'no full-window fallback')
  // Clear of the dock toggle that sits over the Inbox's top-right corner.
  assert.ok(bar.classList.contains('pr-[var(--dock-toggle-pad)]'))
  await card.unmount()
})

test('a view hidden after Take over hands the desktop back', async () => {
  holds.length = 0
  phase = { kind: 'connected' }
  let resize: ResizeObserverCallback | undefined

  class ManualResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      resize = callback
    }
    observe = noop
    unobserve = noop
    disconnect = noop
  }

  const card = await renderCard(undefined, 'open', desktop, {
    area: true,
    resizeObserver: ManualResizeObserver as unknown as typeof ResizeObserver,
  })
  const area = card.container.querySelector('.header-edge') as unknown as HTMLElement
  let view = {
    left: 256,
    top: 52,
    width: 1136,
    height: 820,
    right: 1392,
    bottom: 872,
    x: 256,
    y: 52,
    toJSON: () => ({}),
  }

  Object.defineProperty(area, 'getBoundingClientRect', { configurable: true, value: () => view })
  await card.click('Take over')
  assert.deepEqual(holds, [true])
  assert.match(card.container.textContent ?? '', /You’re in control/)

  // Switching to the Inbox keeps the chat mounted but hides its zero-width area.
  view = { ...view, width: 0, right: 256 }
  await act(() => resize?.([], {} as ResizeObserver))
  assert.deepEqual(holds, [true, false])
  assert.doesNotMatch(card.container.textContent ?? '', /You’re in control/)
  assert.equal(card.container.querySelector('.fixed'), null)
  await card.unmount()
})

test('the screen of the CLI running on this machine is this window’s own too', async () => {
  const cli = stableDeviceId('machine-key', 'cli')

  streams.length = 0
  phase = { kind: 'connected' }
  here = ['mac-1', cli]
  const card = await renderCard(undefined, 'open', { deviceId: cli, display: 0, title: 'My Mac' })

  assert.ok(streams.length > 0 && streams.every((stream) => stream.id === undefined))
  assert.match(card.container.textContent ?? '', /This step is on this computer’s screen/)
  await card.unmount()
  here = undefined
})
