import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { api } from '../../../api'

import type { DecisionAnswer } from '../../../api/agent-chat-types'
import type { DecisionQuestion } from './decisionFormModel'

// Each take's transcript, handed over when the test says so; the take that stopped last is last.
const transcripts: ((text: string) => void)[] = []

Object.assign(api, {
  voiceTranscribe: () =>
    new Promise((resolve) => {
      transcripts.push((text) => resolve({ text, language: 'en' }))
    }),
})
mock.module('../../../hooks/useTeamRole', () => ({ useTeamRole: () => 'ADMINISTRATOR' }))

const { DecisionOptions } = await import('./DecisionOptions')

const dom = new Window()

class FakeRecorder {
  static readonly isTypeSupported = () => true
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['audio']) })
    this.onstop?.()
  }
}

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element,
  Node: dom.Node,
  // The recording bar sizes its waveform to its width.
  ResizeObserver: dom.ResizeObserver,
  MediaRecorder: FakeRecorder,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })
Object.defineProperty(dom.navigator, 'mediaDevices', {
  configurable: true,
  value: { getUserMedia: async () => ({ getTracks: () => [{ stop: mock() }] }) },
})

const { createRoot } = await import('react-dom/client')

const TWO: DecisionQuestion[] = [
  { question: 'Which region goes first?', options: ['us-east', 'eu-west'], multiSelect: false },
  { question: 'When should it start?', options: ['Today', 'Tomorrow'], multiSelect: false },
]
const REGIONS: DecisionQuestion[] = [
  { question: 'Which regions ship today?', options: ['us-east', 'eu-west'], multiSelect: true },
]

// Lets the microphone open, the recording be read and a transcript land.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)))

/** The card as the Inbox shows it, every question answered in typed words. */
async function card(questions: DecisionQuestion[], words: string[]) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const answers: DecisionAnswer[] = []

  transcripts.length = 0
  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(DecisionOptions, {
          questions,
          disabled: false,
          typeable: true,
          voiceTeamId: 't1',
          onSubmit: (answer: DecisionAnswer) => answers.push(answer),
        }),
      ),
    ),
  )
  const set = (at: number) => container.querySelectorAll('fieldset')[at] as unknown as HTMLElement
  const button = (at: number, name: string) =>
    [...set(at).querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === name || b.textContent === name,
    )
  const press = async (at: number, name: string) => {
    const found = button(at, name)

    assert.ok(found, `question ${String(at + 1)} has "${name}"`)
    await act(async () => found.click())
    await settle()
  }
  const footer = () =>
    [...container.querySelectorAll('button')].at(-1) as unknown as HTMLButtonElement

  for (const [at, text] of words.entries()) {
    await press(at, 'Other…')
    await act(async () => {
      const input = set(at).querySelector('input') as HTMLInputElement
      const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

      setValue?.call(input, text)
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
  }

  return {
    answers,
    press,
    footer,
    words: (at: number) => set(at).querySelector('input')?.value,
    bar: (at: number) => set(at).querySelector('[role="group"]')?.getAttribute('aria-label'),
    send: async () => {
      await act(async () => footer().click())
      await settle()
    },
    /** Return in a question's field: the field's own submit. */
    enter: async (at: number) => {
      await act(async () => {
        const event = new dom.Event('submit', { bubbles: true, cancelable: true })

        set(at)
          .querySelector('form')
          ?.dispatchEvent(event as unknown as Event)
      })
      await settle()
    },
    /** The transcript of the take that stopped last arrives. */
    land: async (text: string) => {
      const next = transcripts.pop()

      assert.ok(next, 'a take is being transcribed')
      next(text)
      await settle()
    },
    close: async () => {
      await act(() => root.unmount())
      container.remove()
    },
  }
}

for (const [stage, name] of [
  ['recording', 'Recording voice input'],
  ['transcribing', 'Transcribing…'],
] as const) {
  const dictate = async (questions: DecisionQuestion[], words: string[]) => {
    const shown = await card(questions, words)
    const last = questions.length - 1

    await shown.press(last, 'Voice input')
    if (stage === 'transcribing') await shown.press(last, 'Stop and insert text')
    assert.equal(shown.bar(last), name)

    return shown
  }
  const finish = async (shown: Awaited<ReturnType<typeof card>>, last: number) => {
    if (stage === 'recording') await shown.press(last, 'Stop and insert text')
    await shown.land('after the review')
  }

  test(`Send waits for an answer still ${stage}, then sends its words`, async () => {
    const shown = await dictate(REGIONS, ['ap-south'])

    try {
      await shown.send()
      assert.deepEqual(shown.answers, [], 'Send left out what was being said')
      assert.equal(shown.footer().disabled, true)
      await finish(shown, 0)
      assert.equal(shown.footer().disabled, false)
      await shown.send()
      assert.deepEqual(shown.answers, [{ text: 'ap-south after the review' }])
    } finally {
      await shown.close()
    }
  })

  test(`Return in another question waits for an answer still ${stage}`, async () => {
    const shown = await dictate(TWO, ['eu-west first', 'Tomorrow'])

    try {
      await shown.enter(0)
      assert.deepEqual(shown.answers, [], 'Return left out what was being said')
      await finish(shown, 1)
      await shown.enter(0)
      assert.deepEqual(shown.answers, [
        { questions: [{ text: 'eu-west first' }, { text: 'Tomorrow after the review' }] },
      ])
    } finally {
      await shown.close()
    }
  })

  test(`↑ on one answer waits for another still ${stage}, and keeps its words`, async () => {
    const shown = await dictate(TWO, ['eu-west', 'Tomorrow'])

    try {
      await shown.press(0, 'Voice input')
      await shown.press(0, 'Stop and send')
      await shown.land('goes first')
      assert.deepEqual(shown.answers, [], '↑ left out what was being said')
      assert.equal(shown.words(0), 'eu-west goes first')
      await finish(shown, 1)
      await shown.send()
      assert.deepEqual(shown.answers, [
        { questions: [{ text: 'eu-west goes first' }, { text: 'Tomorrow after the review' }] },
      ])
    } finally {
      await shown.close()
    }
  })
}

test('↑ on the only take still sends the card once its words are in', async () => {
  const shown = await card(TWO, ['eu-west', 'Tomorrow'])

  try {
    await shown.press(1, 'Voice input')
    await shown.press(1, 'Stop and send')
    await shown.land('after the review')
    assert.deepEqual(shown.answers, [
      { questions: [{ text: 'eu-west' }, { text: 'Tomorrow after the review' }] },
    ])
  } finally {
    await shown.close()
  }
})

test('Send is back when a take is discarded, or its field is closed', async () => {
  const shown = await card(TWO, ['eu-west', 'Tomorrow'])

  try {
    await shown.press(1, 'Voice input')
    await shown.press(1, 'Discard recording')
    assert.equal(shown.footer().disabled, false)

    // An option picked instead closes the field, and the take with it.
    await shown.press(1, 'Voice input')
    await shown.press(1, 'Today')
    assert.equal(shown.footer().disabled, false)
    await shown.send()
    assert.deepEqual(shown.answers, [{ questions: [{ text: 'eu-west' }, { choices: ['Today'] }] }])
  } finally {
    await shown.close()
  }
})
