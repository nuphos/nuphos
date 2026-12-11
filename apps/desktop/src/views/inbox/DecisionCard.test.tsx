import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useRef } from 'react'

import type { AgentConversation, AgentInputRequest } from '../../api/agent-types'
import type { ReactNode } from 'react'

// The live view, as a computer card opens it, without a stream.
mock.module('../useLiveDesktop', () => ({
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
// The team the body is read with, where a cited file needs it.
mock.module('../../components/agent/MessageResponse', () => ({
  MessageResponse: ({ children, teamId }: { children: ReactNode; teamId?: string }) =>
    createElement('div', { 'data-team-id': teamId }, children),
}))

// The files a question attaches, as the ids and team they are read with.
mock.module('../../components/channels/ChannelFiles', () => ({
  PushedFiles: ({ teamId, groupIds }: { teamId: string; groupIds: string[] }) =>
    createElement('div', { 'data-files': groupIds.join(','), 'data-files-team': teamId }),
}))

const { DecisionCard } = await import('./DecisionCard')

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

const conversation = {
  sessionId: 'task-1',
  title: 'Sign-in task',
  canManage: true,
} as AgentConversation
const request: AgentInputRequest = {
  id: 'call-1',
  category: 'computer',
  question: 'Sign in to the staging dashboard',
  body: 'The site wants a sign-in only you can do.',
  options: ["I'm done", 'Skip'],
  desktop: { deviceId: 'box-1', display: 2, title: 'Studio Box' },
  askedAt: '2026-11-30T09:00:00Z',
  status: 'open',
}

test('the Inbox shows a computer question as its computer card, not as a choice', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(DecisionCard, {
        teamId: 'team',
        conversation,
        bot: undefined,
        request,
        keys: true,
        onAnswer: () => {},
        onSnooze: () => {},
        onDismiss: () => {},
        onOpenSource: () => {},
      }),
    ),
  )
  const text = container.textContent ?? ''
  const buttons = [...container.querySelectorAll('button')].map((b) => b.textContent)

  assert.match(text, /Computer · Studio Box/)
  assert.ok(buttons.includes('Take over'), `Take over among ${JSON.stringify(buttons)}`)
  // The page's own choice row would number the options, which the computer card never does.
  assert.equal(container.querySelector('h1'), null)
  assert.ok(buttons.includes('Snooze') && buttons.includes('Dismiss'))
  await act(() => root.unmount())
})

test('the Inbox reads a question body with its team, so a file it cites can load', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(DecisionCard, {
        teamId: 'team',
        conversation,
        bot: undefined,
        request: {
          id: 'call-2',
          category: 'approval',
          question: 'Ship the new header?',
          body: '![header](https://nuphos.ai/_reply-images/0123456789abcdef01234567)',
          options: ['Ship it', 'Wait'],
          askedAt: '2026-11-30T09:00:00Z',
          status: 'open',
        },
        keys: true,
        onAnswer: () => {},
        onSnooze: () => {},
        onDismiss: () => {},
        onOpenSource: () => {},
      }),
    ),
  )
  const body = [...container.querySelectorAll('[data-team-id]')].find((el) =>
    el.textContent?.includes('_reply-images'),
  )

  assert.equal(body?.getAttribute('data-team-id'), 'team')
  await act(() => root.unmount())
})

test('the Inbox shows the files a question attaches, under its body', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(DecisionCard, {
        teamId: 'team',
        conversation,
        bot: undefined,
        request: {
          id: 'call-3',
          category: 'approval',
          question: 'Ship the new header?',
          body: 'The new header, as built.',
          options: ['Ship it', 'Wait'],
          files: ['0123456789abcdef01234567', '89abcdef0123456789abcdef'],
          askedAt: '2026-11-30T09:00:00Z',
          status: 'open',
        },
        keys: true,
        onAnswer: () => {},
        onSnooze: () => {},
        onDismiss: () => {},
        onOpenSource: () => {},
      }),
    ),
  )
  const files = container.querySelector('[data-files]')

  assert.equal(
    files?.getAttribute('data-files'),
    '0123456789abcdef01234567,89abcdef0123456789abcdef',
  )
  assert.equal(files?.getAttribute('data-files-team'), 'team')
  // After the body, before the options.
  const ship = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Ship it')

  assert.ok(ship && files?.compareDocumentPosition(ship) === dom.Node.DOCUMENT_POSITION_FOLLOWING)
  await act(() => root.unmount())
})
