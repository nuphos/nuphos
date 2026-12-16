import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  botChatFallbackWorking,
  botDescendantIds,
  botWorkOf,
  heldWords,
  runStartedAt,
  stepOf,
  workSince,
} from './botWork.ts'

import type { RuntimeExecution } from '../../lib/runtimeExecution.ts'
import type { Run } from '../sidebar/bot-activity.ts'

const idle: RuntimeExecution = { state: 'idle', schemaVersion: 2 }
const turn = (extra: Partial<RuntimeExecution> = {}): RuntimeExecution => ({
  state: 'active',
  schemaVersion: 2,
  phase: 'running',
  ...extra,
})
const run = (sessionId: string, runtimeState: RuntimeExecution | undefined, fields = {}): Run => ({
  conversation: {
    sessionId,
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: '',
    lastActiveAt: '',
    ...fields,
  } as Run['conversation'],
  runtimeState,
})

test('a resting Bot and a failed one show nothing', () => {
  assert.equal(botWorkOf(run('bot', idle), [run('kid', idle)], 'c'), null)
  assert.equal(
    botWorkOf(run('bot', { state: 'idle', schemaVersion: 2, phase: 'failed' }), [], 'c'),
    null,
  )
  assert.equal(botWorkOf(undefined, [], 'c'), null)
})

test('the pill speaks for a turn this chat woke, and of none that it did not', () => {
  const chat = botWorkOf(run('bot', turn({ channelIds: ['c'] })), [], 'c')

  assert.equal(chat?.kind, 'turn')
  // A Trigger, another chat or a sub-agent's report woke this one: the Bot's
  // face says it works, and this chat is told nothing it cannot act on.
  assert.equal(botWorkOf(run('bot', turn()), [], 'c'), null)
  assert.equal(botWorkOf(run('bot', turn({ channelIds: ['elsewhere'] })), [], 'c'), null)
  // What waits for someone here is still said, whichever chat woke the turn.
  const kid = run('Preview', turn())
  const waiting = botWorkOf(run('bot', turn({ channelIds: ['elsewhere'] })), [kid], 'c')

  assert.equal(waiting?.kind, 'waiting')
})

test('a running shell command outranks a tool, which outranks thinking', () => {
  const state = turn({
    tools: [
      { id: '1', status: 'running', title: 'Read file' },
      { id: '2', terminal: { terminalId: 't', command: 'pnpm  build\n', status: 'running' } },
    ],
  })

  assert.deepEqual(stepOf(state), { kind: 'command', command: 'pnpm build' })
  assert.deepEqual(stepOf(turn({ tools: [{ id: '1', status: 'running', title: 'Read file' }] })), {
    kind: 'tool',
    title: 'Read file',
  })
  assert.deepEqual(stepOf(turn({ tools: [{ id: '1', status: 'completed', title: 'x' }] })), {
    kind: 'thinking',
  })
  assert.deepEqual(stepOf(undefined), { kind: 'thinking' })
})

test('a Bot whose turn ended while its sub-agents work waits on them', () => {
  const busy = run('Preview', turn())
  const background = run('Docs', { ...idle, phase: 'background_tools' })
  const work = botWorkOf(run('bot', idle), [busy, run('Done', idle), background], 'c')

  assert.equal(work?.kind, 'waiting')
  assert.deepEqual(
    work?.kids.map((kid) => kid.conversation.sessionId),
    ['Preview', 'Docs'],
  )
})

test("the Bot's own background work, with no sub-agent at it, is background", () => {
  const work = botWorkOf(run('bot', { ...idle, phase: 'background_tools' }), [], 'c')

  assert.equal(work?.kind, 'background')
})

test('a question from the Bot or a sub-agent is asking', () => {
  const asking = {
    inputRequests: [
      { id: 'q', category: 'x', question: 'Which region?', status: 'open', askedAt: '' },
    ],
  }
  const work = botWorkOf(run('bot', idle), [run('kid', turn(), asking)], 'c')

  assert.equal(work?.kind, 'asking')
  assert.equal(work?.kind === 'asking' && work.question, 'Which region?')
})

const ask = (id: string, askedAt: string) => ({
  inputRequests: [{ id, category: 'x', question: `${id}?`, status: 'open', askedAt }],
})

test('several open questions name the oldest and say how many', () => {
  const work = botWorkOf(
    run('bot', idle, ask('newer', '2026-11-14T00:00:00Z')),
    [run('kid', idle, ask('older', '2026-11-13T00:00:00Z'))],
    'c',
  )

  assert.deepEqual(work?.kind === 'asking' && [work.question, work.id, work.count], [
    'older?',
    'older',
    2,
  ])
})

test("a run's start reads both list formats and nothing else", () => {
  const started = (startedAt: string | null) =>
    runStartedAt(run('bot', turn(), { activeRun: { streamId: 's', startedAt } }))

  assert.equal(started('2026-11-13T12:00:00.000Z'), Date.parse('2026-11-13T12:00:00.000Z'))
  // The shared run store keeps epoch milliseconds, which Date.parse cannot read.
  assert.equal(started('1763035200000'), 1763035200000)
  assert.equal(started(null), undefined)
  assert.equal(started('soon'), undefined)
  assert.equal(runStartedAt(run('bot', turn())), undefined)
})

test("the Bot's own turn counts from its run, and shows no time without one", () => {
  const bot = run('bot', turn({ channelIds: ['c'] }), {
    activeRun: { streamId: 's', startedAt: '1000' },
  })

  assert.equal(workSince(botWorkOf(bot, [], 'c'), bot), 1000)
  const unknown = run('bot', turn({ channelIds: ['c'] }))

  assert.equal(workSince(botWorkOf(unknown, [], 'c'), unknown), undefined)
})

test('waiting counts from the earliest sub-agent that says when it started', () => {
  const kids = [
    run('a', turn(), { activeRun: { streamId: 'a', startedAt: '5000' } }),
    run('b', turn(), { activeRun: { streamId: 'b', startedAt: '3000' } }),
    run('c', turn()),
  ]
  const bot = run('bot', idle)

  assert.equal(workSince(botWorkOf(bot, kids, 'c'), bot), 3000)
  assert.equal(workSince(botWorkOf(bot, [run('c', turn())], 'c'), bot), undefined)
})

// A question can stay open for days; its card already shows when it was asked.
test('a question and background work show no time', () => {
  const kid = run('kid', turn(), {
    inputRequests: [
      { id: 'q', category: 'x', question: 'Q?', status: 'open', askedAt: '2026-11-13T12:00:00Z' },
    ],
  })
  const bot = run('bot', idle)

  assert.equal(botWorkOf(bot, [kid], 'c')?.kind, 'asking')
  assert.equal(workSince(botWorkOf(bot, [kid], 'c'), bot), undefined)
  const busy = run('bot', { ...idle, phase: 'background_tools' })

  assert.equal(workSince(botWorkOf(busy, [], 'c'), busy), undefined)
  assert.equal(workSince(null, bot), undefined)
})

test('an active plan is shown as a step without inventing a tool', () => {
  assert.deepEqual(stepOf(turn({ phase: 'plan', label: 'Inspect fictional project', tools: [] })), {
    kind: 'words',
    text: 'Inspect fictional project',
  })
})

test("the agent's own words for a call outrank the command and the tool's name", () => {
  const running = {
    id: 'call-1',
    status: 'in_progress',
    title: 'mcp__nuphos-tools__channel_post',
    description: 'Checking how the\n  Bot list is filtered',
    terminal: { terminalId: 't1', command: 'rg --files', status: 'running' as const },
  }

  assert.deepEqual(stepOf(turn({ tools: [running] })), {
    kind: 'words',
    text: 'Checking how the Bot list is filtered',
  })
  // A call that is over does not describe live work; the running shell does.
  assert.deepEqual(stepOf(turn({ tools: [{ ...running, status: 'completed' }] })), {
    kind: 'command',
    command: 'rg --files',
  })
  // Without words, the raw title stands as it did before.
  assert.deepEqual(
    stepOf(turn({ tools: [{ id: 'c', status: 'in_progress', title: 'Terminal' }] })),
    { kind: 'tool', title: 'Terminal' },
  )
})

test("the chat's line keeps the last words until the agent says new ones", () => {
  const words = "Reading this week's posts"
  const said = turn({
    tools: [
      {
        id: 'c',
        status: 'in_progress',
        title: 'mcp__nuphos-tools__channel_read',
        description: words,
      },
    ],
  })
  const plain = turn({ tools: [{ id: 'c', status: 'in_progress', title: 'Edit' }] })

  assert.equal(heldWords('', said, true), words)
  // A call that describes nothing leaves the words standing, rather than
  // dropping the line back to "Thinking…" for the seconds it runs.
  assert.equal(heldWords(words, plain, true), words)
  assert.equal(heldWords('', plain, true), '')
  // A closed line forgets: the next turn opens on its own words.
  assert.equal(heldWords(words, said, false), '')
})

test("a tool call the Bot's turn waits on asks its owner, by the tool's title", () => {
  const waiting = turn({
    requestPending: true,
    requests: [{ waitId: 'w1', kind: 'agent-permission', ref: 'call-1', createdAt: 1_000 }],
    tools: [{ id: 'call-1', status: 'pending', title: 'Delete the staging bucket' }],
  })

  assert.deepEqual(botWorkOf(run('bot', waiting), [], 'c'), {
    kind: 'asking',
    question: 'Delete the staging bucket',
    id: 'call-1',
    count: 1,
    kids: [],
  })
})

test('the pill keeps saying setup while it runs, so a stalled setup can be opened', () => {
  for (const botOnboarding of ['pending', 'active'])
    assert.equal(botWorkOf(run('bot', idle, { botOnboarding }), [], 'c')?.kind, 'onboarding')
})

const snoozed = (snoozedUntil: string) => ({
  inputRequests: [
    {
      id: 'q',
      category: 'x',
      question: 'Which region?',
      status: 'open',
      askedAt: '2026-11-13T00:00:00Z',
      snoozedUntil,
    },
  ],
})

test('a question snoozed to a time still to come leaves the pill until then', () => {
  assert.equal(botWorkOf(run('bot', idle, snoozed('2999-01-01T09:00:00Z')), [], 'c'), null)
  assert.equal(
    botWorkOf(run('bot', idle), [run('kid', idle, snoozed('2999-01-01T09:00:00Z'))], 'c'),
    null,
  )
  assert.equal(
    botWorkOf(run('bot', idle, snoozed('2026-01-01T09:00:00Z')), [], 'c')?.kind,
    'asking',
  )
})

test('botDescendantIds collects direct and nested sub-Tasks while excluding Bots and channels', () => {
  const ids = botDescendantIds(
    [
      { sessionId: 'bot', avatar: 'leo' },
      { sessionId: 'chat', kind: 'channel', parentSessionId: 'bot' },
      { sessionId: 'kid', parentSessionId: 'bot' },
      { sessionId: 'grandkid', parentSessionId: 'kid' },
      { sessionId: 'sub-bot', parentSessionId: 'bot', avatar: 'pair' },
      { sessionId: 'other', parentSessionId: 'other-bot' },
    ],
    'bot',
  )

  assert.deepEqual([...ids].sort(), ['grandkid', 'kid'])
})

test('botChatFallbackWorking activates for active main turns or running sub-Tasks unless suppressed', () => {
  const channelId = 'chat-1'

  // Live typing in this channel already shows the main working line: no fallback.
  assert.equal(
    botChatFallbackWorking({
      bot: run('bot', turn({ channelIds: [channelId] })),
      kids: [],
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    false,
  )
  // Main Task running without channelIds (no live typing line): fallback shows.
  assert.equal(
    botChatFallbackWorking({
      bot: run('bot', turn()),
      kids: [],
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    true,
  )
  // Main Task answering a different group channel: suppressed in this 1:1 chat.
  assert.equal(
    botChatFallbackWorking({
      bot: run('bot', turn({ channelIds: ['other-channel'] })),
      kids: [],
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    false,
  )
  // Main Task held on a question/tool approval: card answers it, so no fallback.
  assert.equal(
    botChatFallbackWorking({
      bot: run(
        'bot',
        turn({ requests: [{ waitId: 'w', kind: 'agent-permission', createdAt: 1 }] }),
      ),
      kids: [],
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    false,
  )
  // Main Task idle, child Task running, no bottom running Task card: fallback shows.
  assert.equal(
    botChatFallbackWorking({
      bot: run('bot', idle),
      kids: [run('kid', turn())],
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    true,
  )
  // Main Task idle, child Task running, bottom running Task card already visible: suppressed.
  assert.equal(
    botChatFallbackWorking({
      bot: run('bot', idle),
      kids: [run('kid', turn())],
      channelId,
      hasBottomRunningTaskCard: true,
    }),
    false,
  )
  // Child Task only waiting on user input (question card): not actively running, no fallback.
  assert.equal(
    botChatFallbackWorking({
      bot: run('bot', idle),
      kids: [
        run('kid', turn(), {
          inputRequests: [
            { id: 'q', category: 'x', question: 'Pick?', status: 'open', askedAt: '' },
          ],
        }),
      ],
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    false,
  )
  // Before runtimeState arrives, presence busy triggers fallback; once idle, clears.
  assert.equal(
    botChatFallbackWorking({
      bot: undefined,
      kids: [],
      botPresenceState: 'busy',
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    true,
  )
  assert.equal(
    botChatFallbackWorking({
      bot: run('bot', idle),
      kids: [],
      botPresenceState: 'busy',
      channelId,
      hasBottomRunningTaskCard: false,
    }),
    false,
  )
})
