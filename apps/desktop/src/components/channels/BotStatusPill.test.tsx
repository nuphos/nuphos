import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, cloneElement, createElement } from 'react'

import type { BotWork } from './botWork'
import type { Run } from '../sidebar/bot-activity'
import type { ReactElement, ReactNode } from 'react'

let reading: { work: BotWork | null; since: number | undefined } = { work: null, since: undefined }
const shown: string[] = []

mock.module('./useBotWork', () => ({ useBotWork: () => reading, useTicking: () => 60_000 }))
mock.module('./showBotQuestion', () => ({
  showBotQuestion: (_chat: unknown, _team: string, id: string) => shown.push(id),
}))
/** What the pill handed its tooltip on the last render. */
let tip: { content: ReactNode; disabled: boolean } = { content: '', disabled: true }

mock.module('../ui/tooltip', () => ({
  Tooltip: (props: {
    trigger: ReactElement
    children: ReactNode
    content: ReactNode
    disabled: boolean
  }) => {
    tip = { content: props.content, disabled: props.disabled }

    return cloneElement(props.trigger, {}, props.children)
  },
}))

const { BotStatusPill } = await import('./BotStatusPill')

test('the pill rests, opens the Task while working, and shows the oldest question', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    ResizeObserver: dom.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const opened: string[] = []
  const render = (onOpenTask?: (botId: string) => void) =>
    act(() =>
      root.render(
        createElement(BotStatusPill, {
          teamId: 'team',
          botId: 'bot',
          channelId: 'c',
          chat: { current: null },
          onOpenTask,
        }),
      ),
    )
  const button = () => container.querySelector('button') as unknown as HTMLElement | null
  const pill = () =>
    container.querySelector('button, [role="status"]') as unknown as HTMLElement | null

  try {
    // A resting Bot keeps no room in the title bar.
    await render()
    assert.equal(container.innerHTML, '')

    reading = {
      work: { kind: 'turn', step: { kind: 'thinking' }, kids: [] },
      since: 10_000,
    }
    await render((botId) => opened.push(botId))
    // A turn of this chat's own keeps no words in the bar: the time it has run,
    // and the step for a hover, which the pill also gives the button its name by.
    assert.equal(container.textContent, '0:50')
    assert.equal(button()?.getAttribute('aria-label'), 'Thinking…')
    // The bar says nothing of the step, so the hover is left able to say it.
    assert.deepEqual(tip, { content: 'Thinking…', disabled: false })
    await act(() => button()?.click())
    assert.deepEqual(opened, ['bot'])
    // A viewer who may not open the Task gets a plain status, not a button.
    await render()
    assert.equal(button(), null)

    // A Bot getting started opens its Task as well, so a stalled setup can be seen (#5660).
    reading = { work: { kind: 'onboarding', kids: [] }, since: undefined }
    await render((botId) => opened.push(botId))
    assert.equal(container.textContent, 'Getting started')
    await act(() => button()?.click())
    assert.deepEqual(opened, ['bot', 'bot'])

    // A step reads as the chat shows it, so compaction is not "Using Context compacting".
    reading = {
      work: {
        kind: 'turn',
        step: { kind: 'tool', title: 'Context compacting' },
        kids: [],
      },
      since: undefined,
    }
    await render()
    assert.equal(container.textContent, '')
    assert.equal(pill()?.getAttribute('aria-label'), 'Context compacting')

    // Tasks are named in the line itself: one, then several.
    const kid = (title: string) => ({ conversation: { sessionId: title, title } }) as Run
    const waiting = (...titles: string[]): BotWork => ({ kind: 'waiting', kids: titles.map(kid) })

    reading = { work: waiting('Draft notes'), since: undefined }
    await render()
    assert.equal(container.textContent, 'Waiting on 1 Task: Draft notes')
    // Words the bar says in full have no hover: it would only repeat them.
    assert.deepEqual(tip, { content: 'Waiting on 1 Task: Draft notes', disabled: true })
    reading = { work: waiting('Draft notes', 'Verify staging'), since: 15_000 }
    await render()
    assert.equal(container.textContent, 'Waiting on 2 Tasks: Draft notes, Verify staging0:45')

    reading = {
      work: { kind: 'asking', question: 'Connect Sentry?', id: 'q1', count: 2, kids: [] },
      since: undefined,
    }
    await render()
    assert.equal(container.textContent, 'Needs your input (2): Connect Sentry?')
    await act(() => button()?.click())
    assert.deepEqual(shown, ['q1'])
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})
