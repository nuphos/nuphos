import assert from 'node:assert/strict'

import { afterEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentPersistedMessage } from '../../api'
import type { LiveCallEnd, LiveCallState } from '../../lib/live-voice/liveCall'
import type { Message, Tab } from '../agent/panel/model'
import type { ToolPart } from '../agent/panel/parts'

type StartOptions = {
  sessionId: string
  onState?: (state: LiveCallState, end?: LiveCallEnd) => void
}

type StubVoice = {
  options: StartOptions
  end: (end: LiveCallEnd) => void
}

const started: StubVoice[] = []

mock.module('../../lib/live-voice/startLiveVoice.ts', () => ({
  startLiveVoice: (options: StartOptions) => {
    const voice: StubVoice = {
      options,
      end: (end) => options.onState?.('ended', end),
    }

    started.push(voice)

    return Promise.resolve({
      state: () => 'live' as const,
      sendAudio: () => {
        /* stub */
      },
      sendToolResponse: () => {
        /* stub */
      },
      hangUp: () => options.onState?.('ended', { reason: 'hangup' }),
      setMuted: () => {
        /* stub */
      },
      levels: () => ({ input: 0, output: 0 }),
    })
  },
}))

mock.module('../agent/AgentAvatar', () => ({
  AgentAvatar: () => null,
}))

mock.module('../agent/panel/copyTransferImage', () => ({
  copyTransferImage: () => Promise.resolve(),
}))

const dom = new Window()
const pendingApi = new Proxy(
  {},
  {
    get: (_target, key) => {
      if (key === 'onWindowClosing')
        return () => () => {
          /* stub */
        }

      return () => Promise.resolve({ groups: [] })
    },
  },
)

Object.assign(dom, { api: pendingApi })

const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { dismissCall, hangUpCall, keepCallMessageVisible, startCall } =
  await import('../../lib/live-voice/callStore')
const { ChannelMessages } = await import('../channels/ChannelMessages')
const { RetainedConversations } = await import('../agent/panel/Conversation')
const { ConnectCardContext } = await import('../agent/panel/connectCardContext')
const { AuthorizationActionContext } = await import('../agent/panel/parts')
const { useLiveVoiceTranscript } = await import('./useLiveVoiceTranscript')
const { createRoot } = await import('react-dom/client')

afterEach(() => {
  hangUpCall()
  dismissCall()
  started.length = 0
})

const noop = () => {
  /* unused in test */
}

const makePost = (id: string, text: string, minute: number, isBot = false) =>
  ({
    id,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString(),
    metadata: {
      version: 1,
      sender: isBot
        ? { type: 'agent', id: 'bot-1', displayName: 'Trip planner' }
        : { type: 'user', id: 'u1', displayName: 'Alex' },
      source: isBot ? 'agent.thread' : 'nuphos',
      sentAt: new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString(),
    },
  }) as unknown as AgentPersistedMessage

function BotChatHarness({
  channelId,
  messages,
  questionRowText,
}: {
  channelId: string
  messages: AgentPersistedMessage[]
  questionRowText?: string
}) {
  const { callActive, visible, deferredCount } = useLiveVoiceTranscript(channelId, messages, true)

  return createElement(ChannelMessages, {
    messages: visible,
    events: [],
    agents: [],
    viewerId: 'u1',
    teamId: 'team-1',
    channelId,
    onOpenBot: noop,
    hideTyping: callActive,
    voiceTranscriptHeld: deferredCount > 0,
    extraRows: questionRowText
      ? [
          {
            at: Date.UTC(2026, 11, 17, 10, 3),
            key: 'q-1',
            node: createElement('div', { 'data-question-card': 'q-1' }, questionRowText),
          },
        ]
      : [],
  })
}

test('Bot chat drives real callStore: defers messages during call and expands on hang-up, drop/error, and limit', async () => {
  const history = [makePost('h1', 'Earlier hiking plan', 0, false)]
  const during = [
    ...history,
    makePost('v1', 'What is the weather for Saturday?', 1, false),
    makePost('v2', 'Saturday looks sunny with a high of 22C and light wind.', 2, true),
  ]

  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const draw = (messages: AgentPersistedMessage[], questionRowText?: string) =>
    act(() =>
      root.render(
        createElement(BotChatHarness, { channelId: 'chat-1', messages, questionRowText }),
      ),
    )

  await draw(history)
  await act(async () => {
    await startCall({ teamId: 'team-1', sessionId: 'chat-1', name: 'Trip planner' })
    started.at(-1)?.options.onState?.('live')
  })

  // Before speaking: pre-call history shows with no held notice.
  assert.match(container.textContent ?? '', /Earlier hiking plan/)
  assert.equal(container.querySelector('[data-live-voice-transcript-held]'), null)

  // During call: spoken request + Bot reply stay hidden, typed message + open question stay visible.
  await act(() => {
    keepCallMessageVisible('chat-1', 'typed-1')
  })
  const duringWithTyped = [
    ...during,
    makePost('typed-1', 'Also pack two headlamps in the checklist.', 2, false),
  ]

  await draw(duringWithTyped, 'Should I book the trail shuttle?')
  assert.match(container.textContent ?? '', /Earlier hiking plan/)
  assert.doesNotMatch(container.textContent ?? '', /What is the weather for Saturday/)
  assert.doesNotMatch(container.textContent ?? '', /Saturday looks sunny/)
  assert.match(container.textContent ?? '', /Also pack two headlamps in the checklist\./)
  assert.ok(container.querySelector('[data-live-voice-transcript-held]'))
  assert.match(container.textContent ?? '', /Should I book the trail shuttle/)

  // End by hang-up: notice disappears and call messages expand immediately.
  await act(() => {
    hangUpCall()
  })
  assert.equal(container.querySelector('[data-live-voice-transcript-held]'), null)
  assert.match(container.textContent ?? '', /What is the weather for Saturday/)
  assert.match(container.textContent ?? '', /Saturday looks sunny/)

  // Second call ending by dropped connection / failure (`reason: 'failed'`) also expands messages.
  await act(async () => {
    await startCall({ teamId: 'team-1', sessionId: 'chat-1', name: 'Trip planner' })
    started.at(-1)?.options.onState?.('live')
  })
  const secondTurn = [...during, makePost('v3', 'Dropped-call reply text', 3, true)]

  await draw(secondTurn)
  assert.doesNotMatch(container.textContent ?? '', /Dropped-call reply text/)
  assert.ok(container.querySelector('[data-live-voice-transcript-held]'))

  await act(() => {
    started.at(-1)?.end({ reason: 'failed', error: new Error('socket lost') })
  })
  assert.equal(container.querySelector('[data-live-voice-transcript-held]'), null)
  assert.match(container.textContent ?? '', /Dropped-call reply text/)

  // Third call ending by call-length limit (`reason: 'limit'`) also expands messages.
  await act(async () => {
    await startCall({ teamId: 'team-1', sessionId: 'chat-1', name: 'Trip planner' })
    started.at(-1)?.options.onState?.('live')
  })
  const thirdTurn = [...secondTurn, makePost('v4', 'Limit-ended reply text', 4, true)]

  await draw(thirdTurn)
  assert.doesNotMatch(container.textContent ?? '', /Limit-ended reply text/)
  await act(() => {
    started.at(-1)?.end({ reason: 'limit' })
  })
  assert.equal(container.querySelector('[data-live-voice-transcript-held]'), null)
  assert.match(container.textContent ?? '', /Limit-ended reply text/)

  await act(() => root.unmount())
  container.remove()
})

test('Task path keeps unresolved require_auth approvals visible while holding spoken text until call end', async () => {
  const preCall: Message[] = [
    { id: 't-h1', role: 'user', parts: [{ type: 'text', text: 'Inspect staging pods' }] },
  ]
  const approvalTool = (state: ToolPart['state']): ToolPart => ({
    type: 'tool',
    toolCallId: 'tc-auth-1',
    toolName: 'run_command',
    state,
    input: { command: 'kubectl rollout restart deploy/api' },
    authorization: { reason: 'Restarts staging API deployment' },
  })
  const withApproval: Message[] = [
    ...preCall,
    { id: 't-v1', role: 'user', parts: [{ type: 'text', text: 'Restart staging API' }] },
    { id: 't-v2', role: 'assistant', parts: [approvalTool('approval-requested')] },
    {
      id: 't-v3',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Staging rollout is healthy and serving traffic.' }],
    },
  ]
  const afterApproval: Message[] = [
    ...preCall,
    { id: 't-v1', role: 'user', parts: [{ type: 'text', text: 'Restart staging API' }] },
    { id: 't-v2', role: 'assistant', parts: [approvalTool('output-available')] },
    {
      id: 't-v3',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Staging rollout is healthy and serving traffic.' }],
    },
  ]

  const makeTab = (messages: Message[]): Tab => ({
    id: 'tab-1',
    sessionId: 'task-1',
    title: 'Staging rollout',
    messages,
    streaming: false,
  })

  const decisions: [string, string][] = []
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const drawTask = (messages: Message[]) => {
    const tab = makeTab(messages)

    return act(() =>
      root.render(
        createElement(
          AuthorizationActionContext.Provider,
          {
            value: {
              activeToolCallId: 'tc-auth-1',
              busy: null,
              decide: (id: string, decision: string) => {
                decisions.push([id, decision])
              },
            },
          },
          createElement(
            ConnectCardContext.Provider,
            {
              value: {
                openQuestions: [
                  {
                    id: 'q-task-1',
                    question: 'Proceed to canary?',
                    options: ['Yes', 'Wait'],
                  },
                ],
                send: noop,
              },
            },
            createElement(RetainedConversations, {
              tabs: [tab],
              shown: tab,
              visible: true,
              teamId: 'team-1',
              onLoadEarlier: noop,
            }),
          ),
        ),
      ),
    )
  }

  await drawTask(preCall)
  await act(async () => {
    await startCall({ teamId: 'team-1', sessionId: 'task-1', name: 'Staging rollout' })
    started.at(-1)?.options.onState?.('live')
  })

  // During call: spoken prompt and text reply stay hidden, while typed message + approval + open question stay visible.
  await act(() => {
    keepCallMessageVisible('task-1', 't-typed-1')
  })
  const typedMsg: Message = {
    id: 't-typed-1',
    role: 'user',
    parts: [{ type: 'text', text: 'Keep canary traffic at 10% for now.' }],
  }

  await drawTask([...withApproval, typedMsg])
  assert.match(container.textContent ?? '', /Inspect staging pods/)
  assert.doesNotMatch(container.textContent ?? '', /Restart staging API/)
  assert.doesNotMatch(container.textContent ?? '', /Staging rollout is healthy/)
  assert.match(container.textContent ?? '', /Keep canary traffic at 10% for now\./)
  assert.match(container.textContent ?? '', /Restarts staging API deployment/)
  assert.match(container.textContent ?? '', /Approve once/)
  assert.match(container.textContent ?? '', /Proceed to canary\?/)
  assert.ok(container.querySelector('[data-live-voice-transcript-held]'))

  // Clicking Approve once during the call invokes the authorization handler.
  const approveButton = [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes('Approve once'),
  ) as unknown as HTMLElement | undefined

  assert.ok(approveButton, 'Approve once button must be rendered during an active call')
  await act(() => {
    approveButton.click()
  })
  assert.deepEqual(decisions, [['tc-auth-1', 'once']])

  // Once the approval is resolved, that tool message folds back into the held transcript.
  await drawTask(afterApproval)
  assert.doesNotMatch(container.textContent ?? '', /Restarts staging API deployment/)
  assert.doesNotMatch(container.textContent ?? '', /Approve once/)
  assert.ok(container.querySelector('[data-live-voice-transcript-held]'))

  // Call ends by failure: all Task messages expand immediately.
  await act(() => {
    started.at(-1)?.end({ reason: 'failed', error: new Error('network error') })
  })
  assert.equal(container.querySelector('[data-live-voice-transcript-held]'), null)
  assert.match(container.textContent ?? '', /Restart staging API/)
  assert.match(container.textContent ?? '', /Staging rollout is healthy/)

  await act(() => root.unmount())
  container.remove()
})
