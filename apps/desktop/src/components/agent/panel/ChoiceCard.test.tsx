import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ConnectCardContextValue } from './connectCardContext'
import type { DecisionQuestion } from './decisionFormModel'
import type { CardAnswerState } from './replyTarget'
import type { DecisionAnswer } from '../../../api/agent-chat-types'
import type { ReactNode } from 'react'

// The answer field's voice input reads the team role, which needs no query client here.
mock.module('../../../hooks/useTeamRole', () => ({ useTeamRole: () => 'ADMINISTRATOR' }))
// The team the body is read with, where a cited file needs it.
mock.module('../MessageResponse', () => ({
  MessageResponse: ({ children, teamId }: { children: ReactNode; teamId?: string }) =>
    createElement('div', { 'data-team-id': teamId }, children),
}))

// The files a question attaches, as the ids and team they are read with.
mock.module('../../channels/ChannelFiles', () => ({
  PushedFiles: ({ teamId, groupIds }: { teamId: string; groupIds: string[] }) =>
    createElement('div', { 'data-files': groupIds.join(','), 'data-files-team': teamId }),
}))

const { ChoiceCard } = await import('./ChoiceCard')
const { CardConversationContext, ConnectCardContext } = await import('./connectCardContext')

test('the card leads with its question, answers with its buttons, and is snoozed or dismissed with them', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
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
  const answers: DecisionAnswer[] = []
  const dismissed: [string, string | undefined][] = []
  // Whether the server withdraws the question the card dismisses.
  let withdrawn = false
  const ctx: ConnectCardContextValue = {
    send: () => true,
    // Refused, so the card stays open for the next step.
    answer: (answer) => {
      answers.push(answer)

      return false
    },
    dismiss: (card, reason) => {
      dismissed.push([card.toolCallId, reason])

      return Promise.resolve(withdrawn)
    },
    // Only its owner snoozes a question, so a card is given this only for them.
    snooze: () => {},
    source: createElement('span', null, 'Release notes · 5:52 PM'),
  }
  const render = (value: ConnectCardContextValue | null, state: CardAnswerState = 'open') =>
    act(() =>
      root.render(
        createElement(
          ConnectCardContext.Provider,
          { value },
          createElement(ChoiceCard, {
            // A fresh card for each state, so a dismiss drawn before doesn't carry over.
            key: state,
            toolCallId: 'q1',
            category: 'approval',
            question: 'Merge the release branch?',
            body: 'CI is green.',
            options: ['Merge', 'Wait'],
            state,
          }),
        ),
      ),
    )
  const buttons = () => [...container.querySelectorAll('button')] as unknown as HTMLButtonElement[]
  const button = (label: string) => buttons().find((item) => item.textContent === label)
  // Async, so what an answer or a dismiss settles is drawn before the next assertion.
  const click = (label: string) => act(async () => button(label)?.click())

  try {
    await render(ctx)
    // Who asked, then the question as the heading: no category label over it.
    assert.equal(container.querySelector('h3')?.textContent, 'Merge the release branch?')
    // The question is one line, cut with an ellipsis, never wrapped across several.
    assert.match(container.querySelector('h3')?.className ?? '', /\btruncate\b/)
    assert.doesNotMatch(container.querySelector('h3')?.className ?? '', /whitespace-pre-wrap/)
    assert.match(container.textContent ?? '', /^Release notes · 5:52 PMMerge the release branch\?/)
    assert.doesNotMatch(container.textContent ?? '', /Approval needed|Agent:/)
    // One row of the same pill: the options, "Other…", Snooze and Dismiss, none filled.
    assert.deepEqual(
      buttons().map((item) => [item.textContent, item.className.includes('bg-action-primary')]),
      [
        ['Merge', false],
        ['Wait', false],
        ['Other…', false],
        ['Snooze', false],
        ['Dismiss', false],
      ],
    )
    // They are option buttons like Wait, not small text beside the row.
    assert.equal(button('Snooze')?.className, button('Wait')?.className)
    // Snooze and Dismiss each lead with an icon, which tells them from the answers.
    assert.notEqual(button('Snooze')?.querySelector('svg'), null)
    assert.notEqual(button('Dismiss')?.querySelector('svg'), null)
    assert.equal(button('Wait')?.querySelector('svg'), null)
    // So is "Other…": every way to deal with the question is a button of the same kind.
    assert.equal(button('Other…')?.className, button('Wait')?.className)
    assert.equal(button('Dismiss')?.className, button('Wait')?.className)
    assert.equal(button('Snooze')?.parentElement, button('Wait')?.parentElement)
    // A viewer who is not its owner is offered no Snooze.
    await render({ ...ctx, snooze: undefined })
    assert.equal(button('Snooze'), undefined)
    assert.notEqual(button('Dismiss'), undefined)
    await render(ctx)
    assert.equal(new Set(buttons().map((item) => item.className)).size, 1, 'the row is one style')

    await click('Wait')
    assert.deepEqual(answers, [{ choices: ['Wait'] }])

    // "Other…" opens the field under the options, which stay.
    assert.equal(container.querySelector('input'), null)
    await click('Other…')
    assert.notEqual(container.querySelector('input'), null)
    assert.notEqual(button('Merge'), undefined)
    // Esc closes it and keeps what was typed for when it opens again.
    await act(async () => {
      const input = container.querySelector('input') as unknown as HTMLInputElement
      const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

      setValue?.call(input, 'After the freeze')
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
    await act(async () => {
      container
        .querySelector('input')
        ?.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(container.querySelector('input'), null)
    await click('Other…')
    assert.equal(container.querySelector('input')?.value, 'After the freeze')

    // Dismiss opens an optional reason first, and sends nothing until it is confirmed.
    await click('Dismiss')
    assert.deepEqual(dismissed, [])
    const reasonField = () =>
      container.querySelector(
        'input[aria-label="Reason (optional)"]',
      ) as unknown as HTMLInputElement | null

    assert.equal(reasonField()?.maxLength, 1_000)
    // Esc puts it away without dismissing; Dismiss opens it again.
    await act(async () => {
      reasonField()?.dispatchEvent(
        new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    })
    assert.equal(reasonField(), null)
    assert.deepEqual(dismissed, [])
    await click('Dismiss')
    assert.notEqual(reasonField(), null)
    // Leaving it empty dismisses without a reason. The server refused, so the card stays live.
    await click('Dismiss↵')
    assert.deepEqual(dismissed, [['q1', '']])
    assert.notEqual(button('Dismiss'), undefined)
    assert.doesNotMatch(container.textContent ?? '', /Dismissed/)

    // A reason is sent trimmed, with the dismissal.
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

      setValue?.call(reasonField(), '  Not this week  ')
      reasonField()?.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
    withdrawn = true
    await click('Dismiss↵')
    assert.deepEqual(dismissed, [
      ['q1', ''],
      ['q1', 'Not this week'],
    ])
    // Withdrawn: it says so, and nothing on it answers or dismisses any more.
    assert.match(container.textContent ?? '', /Dismissed\. It carries on without an answer\./)
    assert.equal(button('Dismiss'), undefined)
    assert.equal(button('Other…'), undefined)
    assert.equal(button('Merge')?.disabled, true)

    // A card that cannot be answered here offers neither, and one from this chat names no source.
    await render({ ...ctx, source: undefined }, 'offline')
    assert.equal(button('Dismiss'), undefined)
    assert.equal(button('Snooze'), undefined)
    assert.match(container.textContent ?? '', /^Merge the release branch\?/)
    assert.match(container.textContent ?? '', /You can read this question here but not answer it\./)
    assert.equal(button('Merge')?.disabled, true)
    // A question no longer open, as one its agent withdrew, says so beside its disabled options.
    await render(ctx, 'closed')
    assert.equal(button('Merge')?.disabled, true)
    assert.equal(button('Wait')?.disabled, true)
    assert.match(
      container.textContent ?? '',
      /This question is no longer open\. It was answered elsewhere or withdrawn\./,
    )
    assert.doesNotMatch(container.textContent ?? '', /Reply below to answer\./)
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test('a single- and a multi-select question are one option row: multiSelect only picks any number and sends them', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
    Element: dom.Element,
    Node: dom.Node,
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
  const answers: DecisionAnswer[] = []
  const ctx: ConnectCardContextValue = {
    send: () => true,
    answer: (answer) => {
      answers.push(answer)

      return false
    },
    dismiss: () => Promise.resolve(false),
  }
  const render = (multiSelect: boolean, questions?: DecisionQuestion[], category = 'preference') =>
    act(() =>
      root.render(
        createElement(
          ConnectCardContext.Provider,
          { value: ctx },
          createElement(ChoiceCard, {
            key: `${String(multiSelect)}${String(questions?.length)}${category}`,
            toolCallId: 'q1',
            category,
            question: 'Which regions first?',
            options: ['us-east', 'eu-west', 'ap-northeast'],
            multiSelect,
            questions,
            state: 'open',
          }),
        ),
      ),
    )
  const buttons = () => [...container.querySelectorAll('button')] as unknown as HTMLButtonElement[]
  const button = (label: string) => buttons().find((item) => item.textContent === label)
  const click = (label: string) => act(async () => button(label)?.click())
  const row = () => buttons().map((item) => item.textContent)

  try {
    await render(false)
    const single = row()

    // One row: the options, "Other…" and "Dismiss"; no field until "Other…" opens one.
    assert.deepEqual(single, ['us-east', 'eu-west', 'ap-northeast', 'Other…', 'Dismiss'])
    assert.equal(container.querySelector('input'), null)
    await click('eu-west')
    assert.deepEqual(answers, [{ choices: ['eu-west'] }])

    // A credential question with options is the same row, "Other…" too (#4029).
    await render(false, undefined, 'credential')
    assert.deepEqual(row(), ['us-east', 'eu-west', 'ap-northeast', 'Other…', 'Dismiss'])

    await render(true)
    // The same pills, then one footer: Dismiss, and the send button, saying what is left.
    assert.deepEqual(row(), [
      'us-east',
      'eu-west',
      'ap-northeast',
      'Other…',
      'Dismiss',
      'Answer 1 more',
    ])
    assert.equal(container.querySelector('input'), null)
    // Its options are checkboxes: a click picks, and only Send answers. Other opens a field.
    assert.deepEqual(
      [...container.querySelectorAll('[role="checkbox"]')].map((item) => item.textContent),
      ['us-east', 'eu-west', 'ap-northeast'],
    )
    assert.equal(button('Other…')?.getAttribute('aria-expanded'), 'false')
    assert.equal(button('Answer 1 more')?.disabled, true)
    await click('us-east')
    await click('ap-northeast')
    assert.equal(answers.length, 1)
    assert.equal(button('us-east')?.getAttribute('aria-checked'), 'true')
    assert.equal(button('eu-west')?.getAttribute('aria-checked'), 'false')
    await click('Send')
    assert.deepEqual(answers.at(-1), { choices: ['us-east', 'ap-northeast'] })

    // One entry in `questions` with its own multiSelect, the top level saying nothing of it:
    // its own options, as checkboxes, and a key never answers them.
    await render(false, [
      { question: 'Which regions first?', options: ['x', 'y'], multiSelect: true },
    ])
    assert.deepEqual(row(), ['x', 'y', 'Other…', 'Dismiss', 'Answer 1 more'])
    assert.equal(container.querySelectorAll('[role="checkbox"]').length, 2)
    const sent = answers.length

    await act(async () => {
      dom.document.dispatchEvent(
        new dom.KeyboardEvent('keydown', {
          key: '1',
          code: 'Digit1',
          ctrlKey: true,
          altKey: true,
          bubbles: true,
        }) as unknown as Event,
      )
    })
    assert.equal(answers.length, sent)
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test('an integration this app has no Connect card for offers no words or option, only Snooze and Dismiss', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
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
  const ctx: ConnectCardContextValue = {
    send: () => true,
    answer: () => true,
    dismiss: () => Promise.resolve(true),
    snooze: () => {},
  }

  try {
    await act(() =>
      root.render(
        createElement(
          ConnectCardContext.Provider,
          { value: ctx },
          createElement(ChoiceCard, {
            toolCallId: 'q1',
            category: 'integration',
            question: 'Connect Slack',
            options: ['Done'],
            state: 'open',
            selectOnly: true,
          }),
        ),
      ),
    )
    const labels = [...container.querySelectorAll('button')].map((item) => item.textContent)

    // The server refuses words and options for it (decision_not_answerable).
    assert.deepEqual(labels, ['Snooze', 'Dismiss'])
    assert.match(container.textContent ?? '', /credential picker/)
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test('a card snoozed out of the Inbox says until when, offers Unsnooze, and still takes an answer', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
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
  const answers: DecisionAnswer[] = []
  const snoozed: Date[] = []
  const unsnoozed: string[] = []
  const later = new Date(Date.now() + 3_600_000).toISOString()
  const earlier = new Date(Date.now() - 60_000).toISOString()
  const ctx = (snoozedUntil: string): ConnectCardContextValue => ({
    send: () => true,
    answer: (answer) => {
      answers.push(answer)

      return true
    },
    dismiss: () => Promise.resolve(true),
    snooze: (_card, until) => void snoozed.push(until),
    unsnooze: (card) => void unsnoozed.push(card.toolCallId),
    openQuestions: [
      { id: 'q1', question: 'Merge the release branch?', options: ['Merge', 'Wait'], snoozedUntil },
    ],
  })
  const render = (value: ConnectCardContextValue) =>
    act(() =>
      root.render(
        createElement(
          ConnectCardContext.Provider,
          { value },
          createElement(ChoiceCard, {
            toolCallId: 'q1',
            category: 'approval',
            question: 'Merge the release branch?',
            options: ['Merge', 'Wait'],
            state: 'open',
          }),
        ),
      ),
    )
  const labels = () => [...container.querySelectorAll('button')].map((item) => item.textContent)

  try {
    await render(ctx(later))
    // Snoozed until a time still to come: when it comes back and Unsnooze, in place of Snooze.
    assert.deepEqual(labels(), ['Merge', 'Wait', 'Other…', 'Unsnooze', 'Dismiss'])
    assert.match(container.textContent ?? '', /Snoozed until /)
    assert.equal(container.querySelector('time')?.getAttribute('datetime'), later)
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((item) => item.textContent === 'Unsnooze')
        ?.click(),
    )
    assert.deepEqual(unsnoozed, ['q1'])
    assert.deepEqual(snoozed, [])
    // Its options still answer it.
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((item) => item.textContent === 'Wait')
        ?.click(),
    )
    assert.deepEqual(answers, [{ choices: ['Wait'] }])

    // Once its time has passed it is not snoozed: Snooze again, and no time.
    await act(() => root.unmount())
    const again = createRoot(container as unknown as HTMLElement)

    await act(() =>
      again.render(
        createElement(
          ConnectCardContext.Provider,
          { value: ctx(earlier) },
          createElement(ChoiceCard, {
            toolCallId: 'q1',
            category: 'approval',
            question: 'Merge the release branch?',
            options: ['Merge', 'Wait'],
            state: 'open',
          }),
        ),
      ),
    )
    assert.deepEqual(labels(), ['Merge', 'Wait', 'Other…', 'Snooze', 'Dismiss'])
    assert.doesNotMatch(container.textContent ?? '', /Snoozed until/)
    await act(() => again.unmount())
  } finally {
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test("a card reads its body with the asking conversation's team, so a file it cites can load", async () => {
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
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        CardConversationContext.Provider,
        { value: { teamId: 'team', sessionId: 'task-1' } },
        createElement(ChoiceCard, {
          toolCallId: 'q-files',
          category: 'approval',
          question: 'Ship the new header?',
          body: '![header](https://nuphos.ai/_reply-images/0123456789abcdef01234567)',
          options: ['Ship it', 'Wait'],
          state: 'open',
        }),
      ),
    ),
  )
  const body = [...container.querySelectorAll('[data-team-id]')].find((el) =>
    el.textContent?.includes('_reply-images'),
  )

  assert.equal(body?.getAttribute('data-team-id'), 'team')
  await act(() => root.unmount())
})

test("a card shows the files the agent attached, read with the asking conversation's team", async () => {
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
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const card = (files?: string[]) =>
    createElement(
      CardConversationContext.Provider,
      { value: { teamId: 'team', sessionId: 'task-1' } },
      createElement(ChoiceCard, {
        toolCallId: 'q-attached',
        category: 'approval',
        question: 'Ship the new header?',
        body: 'The new header, as built.',
        options: ['Ship it', 'Wait'],
        ...(files ? { files } : {}),
        state: 'open',
      }),
    )

  await act(() => root.render(card(['0123456789abcdef01234567'])))
  const files = container.querySelector('[data-files]')

  assert.equal(files?.getAttribute('data-files'), '0123456789abcdef01234567')
  assert.equal(files?.getAttribute('data-files-team'), 'team')
  await act(() => root.render(card()))
  assert.equal(container.querySelector('[data-files]'), null)
  await act(() => root.unmount())
})
