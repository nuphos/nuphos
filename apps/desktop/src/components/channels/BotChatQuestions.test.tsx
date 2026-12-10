import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useRef } from 'react'

import type { AgentInputRequest } from '../../api/agent-types'
import type { ReactNode } from 'react'

// The live view, as a computer card opens it, without a stream.
mock.module('../../views/useLiveDesktop', () => ({
  useLiveDesktop: () => ({
    host: useRef<HTMLDivElement>(null),
    phase: { kind: 'connected' },
    holding: false,
    hold: () => {},
    retry: () => {},
  }),
}))
// Another computer than the one this window runs on, so the card shows it live.
mock.module('../../hooks/useLocalRuntimeState', () => ({ useLocalRuntimeState: () => null }))
mock.module('../agent/MessageResponse', () => ({
  MessageResponse: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))

const { BotChatQuestion } = await import('./BotChatQuestions')

function setUpDom() {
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

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })

  return dom
}

const inputRequest: AgentInputRequest = {
  id: 'call-1',
  category: 'computer',
  question: 'Sign in to the staging dashboard',
  options: ["I'm done", 'Skip'],
  desktop: { deviceId: 'box-1', display: 2, title: 'Studio Box' },
  askedAt: '2026-11-30T09:00:00Z',
  status: 'open',
}

test("a Bot's Task asking for its computer is named once above the card", async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(BotChatQuestion, {
        request: { sessionId: 'task-1', title: 'Sign-in task', inputRequest },
        teamId: 'team',
        onOpenSession: () => {},
        onAnswer: () => {},
      }),
    ),
  )
  const sources = [...container.querySelectorAll('button')].filter(
    (b) => b.textContent === 'Sign-in task',
  )

  assert.match(container.textContent ?? '', /Computer · Studio Box/)
  assert.equal(sources.length, 1)
  await act(() => root.unmount())
})

test("a question snoozed out of the Inbox is unsnoozed from its card in the Bot's chat", async () => {
  const dom = setUpDom()
  const unsnoozed: unknown[][] = []
  const answers: unknown[] = []

  Object.assign(dom, {
    api: {
      agentSnoozeDecision: (...args: unknown[]) => {
        unsnoozed.push(args)

        return Promise.resolve({ ok: true, snoozedUntil: null })
      },
    },
  })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(BotChatQuestion, {
        request: {
          sessionId: 'bot-1',
          title: 'Release Bot',
          inputRequest: {
            id: 'call-2',
            category: 'approval',
            question: 'Merge the release branch?',
            options: ['Merge', 'Wait'],
            askedAt: '2026-11-30T09:00:00Z',
            status: 'open',
            snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
          },
        },
        teamId: 'team',
        dismissible: true,
        onAnswer: (answer) => void answers.push(answer),
      }),
    ),
  )
  const unsnooze = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Unsnooze',
  )

  assert.match(container.textContent ?? '', /Snoozed until /)
  await act(async () => unsnooze?.click())
  assert.deepEqual(unsnoozed, [['bot-1', 'call-2', 'team', null]])
  assert.deepEqual(answers, [])
  await act(() => root.unmount())
})
