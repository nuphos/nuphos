import assert from 'node:assert/strict'
import { test } from 'node:test'

import { botWorkOf, heldWords, runStartedAt, stepOf, workSince } from './botWork.ts'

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

test("a turn this chat started is the chat's; one from a sub-agent's report says so", () => {
  const kid = run('Preview', idle)
  const chat = botWorkOf(run('bot', turn({ channelIds: ['c'] })), [kid], 'c')

  assert.equal(chat?.kind, 'turn')
  assert.equal(chat?.kind === 'turn' && chat.reason, 'chat')
  const report = botWorkOf(
    run('bot', turn(), { lastMessage: { text: 'done', from: 'Preview' } }),
    [kid],
    'c',
  )

  assert.equal(report?.kind === 'turn' && report.reason, 'report')
  // Woken by anything else, a schedule say, or a turn about another chat.
  const other = botWorkOf(run('bot', turn({ channelIds: ['elsewhere'] })), [kid], 'c')

  assert.equal(other?.kind === 'turn' && other.reason, 'other')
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

test('the bubble keeps the last words through the quiet between two calls', () => {
  const said = turn({
    tools: [
      { id: 'c', status: 'in_progress', title: 'mcp__a__b', description: 'Reading the plan' },
    ],
  })

  assert.equal(heldWords('', said, true), 'Reading the plan')
  // Between two calls nothing is running; the words stand rather than the dots.
  assert.equal(heldWords('Reading the plan', turn(), true), 'Reading the plan')
  // A step that says nothing about itself is work of its own, not the last
  // sentence still going: the dots say that honestly.
  assert.equal(
    heldWords(
      'Reading the plan',
      turn({ tools: [{ id: 'd', status: 'in_progress', title: 'Edit' }] }),
      true,
    ),
    '',
  )
  assert.equal(
    heldWords(
      'Reading the plan',
      turn({
        tools: [{ id: 'd', terminal: { terminalId: 't', command: 'bun test', status: 'running' } }],
      }),
      true,
    ),
    '',
  )
  // A question is not a step: its card in the chat answers it, so the dots return.
  assert.equal(
    heldWords(
      'Reading the plan',
      turn({ requests: [{ waitId: 'w', kind: 'x', createdAt: 1 }] }),
      true,
    ),
    '',
  )
  // The turn is over: the next one starts from the dots again.
  assert.equal(heldWords('Reading the plan', said, false), '')
  assert.equal(heldWords('', turn(), true), '')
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
