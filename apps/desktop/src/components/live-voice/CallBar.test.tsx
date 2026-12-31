import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { CallSnapshot } from '../../lib/live-voice/callStore'
import type { VoiceUsage } from '../../types/voice-call'

let current: CallSnapshot | null = null
let role = 'ADMINISTRATOR'
let openQuestions: string[] = []
let askedSessionId: string | null = null
const actions: string[] = []

mock.module('../../lib/live-voice/callStore', () => ({
  useLiveCall: () => current,
  callIsOpen: (call: CallSnapshot | null) => Boolean(call && !call.end),
  startCall: () => actions.push('start'),
  hangUpCall: () => actions.push('hang up'),
  setCallMuted: (muted: boolean) => actions.push(muted ? 'mute' : 'unmute'),
  dismissCall: () => actions.push('dismiss'),
}))
mock.module('../../hooks/useTeamRole', () => ({ useTeamRole: () => role }))
mock.module('../agent/summary/useSessionInputRequests', () => ({
  useSessionInputRequests: (sessionId: string | null) => {
    askedSessionId = sessionId

    return {
      requests: sessionId ? openQuestions.map((question) => ({ inputRequest: { question } })) : [],
    }
  },
}))
mock.module('../agent/AgentAvatar', () => ({
  AgentAvatar: ({
    agentId,
    size,
    animated,
    looping,
  }: {
    agentId: string
    size?: number
    animated?: boolean
    looping?: boolean
  }) =>
    createElement('span', {
      'data-bot-avatar': agentId,
      'data-avatar-size': String(size ?? ''),
      'data-avatar-animated': String(Boolean(animated || looping)),
    }),
}))
mock.module('../../app/workspace/openInApp', () => ({
  openInApp: (href: string) => actions.push(href),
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

const { CallBar } = await import('./CallBar')
const { createRoot } = await import('react-dom/client')
const { queryKeys } = await import('../../lib/query/keys')

let usage: VoiceUsage = {
  available: true,
  subscribed: true,
  usedSeconds: 0,
  limitSeconds: null,
  resetsAt: '2027-01-01T00:00:00.000Z',
  billingUrl: 'https://billing.example.com',
}

const call = (over: Partial<CallSnapshot>): CallSnapshot => ({
  teamId: 'team-1',
  sessionId: 'chat-1',
  name: 'Release notes',
  phase: 'live',
  liveAt: Date.now() - 65_000,
  muted: false,
  speaking: false,
  levels: [],
  requests: [],
  remaining: null,
  ...over,
})

/** The bar's text and its buttons' labels for `snapshot`, shown in conversation `sessionId`. */
async function render(snapshot: CallSnapshot | null, sessionId = 'chat-1') {
  current = snapshot
  actions.length = 0
  const client = new QueryClient()

  client.setQueryData(queryKeys.voiceUsage('team-1'), usage)
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(QueryClientProvider, { client }, createElement(CallBar, { sessionId })),
    ),
  )
  const buttons = [...container.querySelectorAll('button')] as unknown as HTMLElement[]
  const result = {
    text: container.textContent ?? '',
    html: container.innerHTML,
    labels: buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent),
    click: (label: string) =>
      act(() =>
        buttons
          .find((button) => (button.getAttribute('aria-label') ?? button.textContent) === label)
          ?.click(),
      ),
    unmount: () => act(() => root.unmount()),
  }

  return result
}

test('shows nothing for another conversation or no call', async () => {
  assert.equal((await render(call({}), 'chat-2')).text, '')
  assert.equal((await render(null)).text, '')
})

test('a live call shows its length and its controls', async () => {
  const bar = await render(call({}))

  assert.match(bar.text, /Listening/)
  assert.match(bar.text, /Talking with Release notes/)
  assert.match(bar.text, /Mic on/)
  assert.match(bar.text, /1:05/)
  assert.deepEqual(bar.labels, ['Mute', 'End call'])
  await bar.click('Mute')
  await bar.click('End call')
  assert.deepEqual(actions, ['mute', 'hang up'])
  await bar.unmount()
})

test('says what the call is doing', async () => {
  const cases: [Partial<CallSnapshot>, RegExp][] = [
    [{ phase: 'connecting', liveAt: undefined }, /Connecting….*Calling Release notes/],
    [{ phase: 'reconnecting' }, /Reconnecting….*Your call is still open/],
    [{ muted: true }, /Muted.*Mic is off · call still open.*Mic off/],
    [{ speaking: true }, /Release notes is speaking.*Speak to interrupt/],
  ]

  for (const [over, expected] of cases) {
    const bar = await render(call(over))

    assert.match(bar.text, expected)
    await bar.unmount()
  }
})

test('lists the requests made during the call', async () => {
  const now = Date.now()
  const during = call({
    requests: [
      { id: '1', text: 'Draft the notes', startedAt: now, changedAt: now, status: 'working' },
      {
        id: '2',
        text: 'Pick a date',
        question: 'Which week?',
        startedAt: now,
        changedAt: now,
        status: 'question',
      },
      { id: '3', text: 'Old answer', startedAt: 0, changedAt: 0, status: 'done' },
      { id: '4', text: 'Check logs', startedAt: now, changedAt: now, status: 'done' },
      { id: '5', text: 'Deploy staging', startedAt: now, changedAt: now, status: 'failed' },
    ],
  })

  openQuestions = ['Which week?']
  const bar = await render(during)

  assert.match(bar.text, /Release notes needs your answer/)
  assert.match(bar.text, /Draft the notes/)
  assert.match(bar.text, /Which week\? · answer it in the chat/)
  assert.match(bar.text, /Check logs · full answer appears after the call/)
  assert.match(bar.text, /Deploy staging didn't finish · details after the call/)
  assert.doesNotMatch(bar.text, /Old answer/)
  await bar.unmount()

  // Answered in the chat: the question leaves the bar.
  openQuestions = []
  const answered = await render(during)

  assert.doesNotMatch(answered.text, /Which week|needs your answer/)
  assert.match(answered.text, /Release notes is working in the background/)
  await answered.unmount()
})

test('warns when few minutes are left', async () => {
  const bar = await render(call({ remaining: { seconds: 3 * 60 + 10, at: Date.now() } }))

  assert.match(bar.text, /3 min left this month · resets Jan 1/)
  await bar.click('Manage plan')
  assert.deepEqual(actions, ['/teams/team-1/settings/billing'])
  await bar.unmount()
})

test('says how the call ended', async () => {
  const at = Date.now()
  const cases: [Partial<CallSnapshot>, RegExp, string][] = [
    [
      { end: { reason: 'hangup', at, chargedSeconds: 70 } },
      /Call ended.*2 min of voice used/,
      'Call again',
    ],
    [{ end: { reason: 'limit', at } }, /the call reached its longest length/, 'Call again'],
    [{ end: { reason: 'minutes', at } }, /Voice minutes used up.*resets Jan 1/, 'Change plan'],
    [{ end: { reason: 'failed', at } }, /Voice isn't available right now/, 'Try again'],
    [
      {
        end: {
          reason: 'failed',
          at,
          error: new Error(
            '__ATLAS_API_ERROR__{"message":"No plan","code":"subscription_required"}',
          ),
        },
      },
      /Live voice needs a subscription/,
      'Close',
    ],
    [{ end: { reason: 'microphone', at } }, /Microphone access needed/, 'Close'],
  ]

  for (const [over, expected, label] of cases) {
    const bar = await render(call(over))

    assert.match(bar.text, expected)
    assert.ok(bar.labels.includes(label), `${label} in ${bar.labels.join(', ')}`)
    if (label === 'Close') assert.ok(!bar.labels.includes('Try again'), bar.labels.join(', '))
    await bar.unmount()
  }
})

test('only a server with billing says who can change the plan', async () => {
  const used = call({ end: { reason: 'minutes', at: Date.now() } })
  const billing = usage
  const cases: [string, string | null, string[], RegExp | null][] = [
    ['ADMINISTRATOR', billing.billingUrl, ['Change plan'], null],
    ['MEMBER', billing.billingUrl, [], /Only team administrators/],
    ['ADMINISTRATOR', null, [], null],
    ['MEMBER', null, [], null],
  ]

  for (const [who, billingUrl, buttons, note] of cases) {
    role = who
    usage = { ...billing, billingUrl }
    const bar = await render(used)

    assert.deepEqual(
      bar.labels.filter((label) => label !== 'Close'),
      buttons,
      who,
    )
    if (note) assert.match(bar.text, note)
    else assert.doesNotMatch(bar.text, /Only team administrators/)
    await bar.unmount()
  }
  role = 'ADMINISTRATOR'
  usage = billing
})

test('a Bot call shows a static 32px avatar while open, keeps the icon when ended, and reads questions from the Bot', async () => {
  const bot = {
    botId: 'bot-1',
    questionsSessionId: 'bot-1',
    face: { id: 'bot-1', name: 'Ops helper', agent: { avatar: '03', provider: 'claude' as const } },
  }
  const open = await render(call({ name: 'Ops helper', bot, speaking: true }))

  assert.equal(askedSessionId, 'bot-1')
  assert.match(open.html, /data-bot-avatar="bot-1"/)
  assert.match(open.html, /data-avatar-size="32"/)
  assert.match(open.html, /data-avatar-animated="false"/)
  await open.unmount()

  // Colleague's public Bot has no questionsSessionId: never looks up the channel or foreign Bot.
  const guest = await render(call({ name: 'Ops helper', bot: { botId: 'bot-1', face: bot.face } }))

  assert.equal(askedSessionId, null)
  await guest.unmount()

  // Ended notices keep the status icon, not the Bot avatar.
  const ended = await render(
    call({ name: 'Ops helper', bot, end: { reason: 'failed', at: Date.now() } }),
  )

  assert.doesNotMatch(ended.html, /data-bot-avatar/)
  await ended.unmount()
})
