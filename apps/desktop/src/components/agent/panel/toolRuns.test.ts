import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, mock, test } from 'node:test'

import { foldedTurnLayout, pendingApproval, segmentParts, turnDisplayParts } from './toolRuns.ts'

import type { Part, ToolPart } from './parts.ts'

let applyEvent: (parts: Part[], event: Record<string, unknown>) => Part[]

before(async () => {
  // stall.ts and streamText.ts stay real: mocking stall.ts hid the crash of #4887 from these tests.
  mock.module('../../../api.ts', { namedExports: { isNetworkError: () => false } })
  mock.module('../../../i18n/index.ts', { namedExports: { t: (text: string) => text } })
  mock.module('../../../lib/frontendErrorReporter.ts', {
    namedExports: { reportFrontendError: () => {} },
  })
  mock.module('../../../lib/ownedAgentStreams.ts', {
    namedExports: { markOwnedAgentStream: () => {} },
  })
  ;({ applyEvent } = await import('./applyEvent.ts'))
})

let nextId = 0
const tool = (toolName = 'bash'): Part => ({
  type: 'tool',
  toolCallId: `call-${String(++nextId)}`,
  toolName,
  state: 'output-available',
})
const text = (t: string): Part => ({ type: 'text', text: t })

test('consecutive plain tool calls fold into one run', () => {
  const parts = [text('Checking.'), tool(), tool(), tool(), text('Done.')]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'part', index: 0 },
    { kind: 'toolRun', indices: [1, 2, 3] },
    { kind: 'part', index: 4 },
  ])
})

test('text between tool calls splits the run so each call keeps its place', () => {
  const parts = [tool(), tool(), text('Now the second half.'), tool(), tool()]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'toolRun', indices: [0, 1] },
    { kind: 'part', index: 2 },
    { kind: 'toolRun', indices: [3, 4] },
  ])
})

test('a lone tool call is already a run, so the slot never jumps when the next call lands', () => {
  const parts = [text('Hi'), tool(), text('Bye')]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'part', index: 0 },
    { kind: 'toolRun', indices: [1] },
    { kind: 'part', index: 2 },
  ])
})

test('parts that render nothing neither join nor split a run', () => {
  const parts: Part[] = [tool(), { type: 'step-start' }, tool('skill'), text('   '), tool()]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'part', index: 1 },
    { kind: 'part', index: 2 },
    { kind: 'part', index: 3 },
    { kind: 'toolRun', indices: [0, 4] },
  ])
})

test('card tools split a run while interleaved thinking stays inside it', () => {
  const parts: Part[] = [
    tool(),
    tool(),
    tool('render_chart'),
    tool(),
    { type: 'reasoning', text: 'hmm' },
    tool(),
    tool(),
  ]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'toolRun', indices: [0, 1] },
    { kind: 'part', index: 2 },
    { kind: 'toolRun', indices: [3, 4, 5, 6] },
  ])
})

test('narration between calls splits the run even beside thinking', () => {
  const reasoning: Part = { type: 'reasoning', text: 'inspect the result' }

  for (const process of [
    [reasoning, text('Narrating.')],
    [text('Narrating.'), reasoning],
  ]) {
    const parts = [tool(), ...process, tool()]

    assert.deepEqual(segmentParts(parts, 0, parts.length), [
      { kind: 'toolRun', indices: [0] },
      { kind: 'part', index: 1 },
      { kind: 'part', index: 2 },
      { kind: 'toolRun', indices: [3] },
    ])
  }
})

test('thinking before the first tool remains a standalone disclosure', () => {
  const parts: Part[] = [
    { type: 'reasoning', text: 'choose an approach' },
    tool(),
    { type: 'reasoning', text: 'inspect the first result' },
    tool(),
  ]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'part', index: 0 },
    { kind: 'toolRun', indices: [1, 2, 3] },
  ])
})

test('thinking after the last tool remains a standalone disclosure', () => {
  const parts: Part[] = [tool(), { type: 'reasoning', text: 'prepare the answer' }]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'toolRun', indices: [0] },
    { kind: 'part', index: 1 },
  ])
})

test('thinking between every call keeps the whole sequence in one run', () => {
  const parts: Part[] = [
    { type: 'reasoning', text: 'check the PR' },
    text('Re-checking the PR state.'),
    { ...tool(), state: 'output-error', errorText: 'exit 1' },
    { type: 'reasoning', text: 'retry with the absolute path' },
    tool(),
    { type: 'reasoning', text: 'verify the merge commit' },
    tool(),
    text('It is merged.'),
  ]

  assert.deepEqual(segmentParts(parts, 0, parts.length), [
    { kind: 'part', index: 0 },
    { kind: 'part', index: 1 },
    { kind: 'toolRun', indices: [2, 3, 4, 5, 6] },
    { kind: 'part', index: 7 },
  ])
})

function replay(events: Record<string, unknown>[]): Part[] {
  return events.reduce<Part[]>((parts, event) => applyEvent(parts, event), [])
}

test('shared stream rows match the mobile clients', () => {
  const file = new URL(
    '../../../../../android/app/src/test/resources/stream-rows.json',
    import.meta.url,
  )
  const examples = JSON.parse(readFileSync(file, 'utf8')) as {
    name: string
    events: Record<string, unknown>[]
    rows: string[]
  }[]

  assert.ok(examples.length > 0)
  for (const example of examples) {
    const parts = replay(example.events)
    const shape = (index: number) => {
      const part = parts[index]

      if (part.type === 'text') return `text:${part.text}`
      if (part.type === 'tool') return `tool.${part.toolCallId}`
      if (part.type === 'reasoning') return 'thinking'

      return 'other'
    }
    const rows = segmentParts(parts, 0, parts.length).map((segment) =>
      segment.kind === 'toolRun'
        ? `run:${segment.indices.map(shape).join(',')}`
        : shape(segment.index),
    )

    assert.deepEqual(rows, example.rows, example.name)
  }
})

function toolEvents(toolCallId: string): Record<string, unknown>[] {
  return [
    { type: 'tool-input-available', toolCallId, toolName: 'bash', input: { command: 'ls' } },
    { type: 'tool-output-available', toolCallId, output: 'ok' },
  ]
}

const runtimeThinking: Record<string, (text: string) => Record<string, unknown>[]> = {
  'built-in agent': (thought) => [
    { type: 'start-step' },
    { type: 'reasoning-start', id: thought },
    { type: 'reasoning-delta', id: thought, delta: thought.slice(0, 4) },
    { type: 'reasoning-delta', id: thought, delta: thought.slice(4) },
    { type: 'reasoning-end', id: thought },
  ],
  'OpenAB Claude Code / Codex': (thought) => [
    { type: 'reasoning-delta', delta: thought.slice(0, 4) },
    { type: 'reasoning-delta', delta: thought.slice(4) },
  ],
}

function isStepStart(parts: Part[], index: number): boolean {
  return parts[index].type === 'step-start'
}

for (const [runtime, thinking] of Object.entries(runtimeThinking)) {
  test(`${runtime}: tool, thinking, tool, thinking, tool streams into one run`, () => {
    const parts = replay([
      ...toolEvents('a'),
      ...thinking('inspect the first result'),
      ...toolEvents('b'),
      ...thinking('inspect the second result'),
      ...toolEvents('c'),
    ])
    const segments = segmentParts(parts, 0, parts.length)
    const runs = segments.filter((segment) => segment.kind === 'toolRun')

    assert.equal(runs.length, 1)
    assert.deepEqual(
      runs[0].indices.map((index) => parts[index].type),
      ['tool', 'reasoning', 'tool', 'reasoning', 'tool'],
    )
    assert.ok(
      segments.every((segment) => segment.kind === 'toolRun' || isStepStart(parts, segment.index)),
    )
  })
}

test('reloaded transcripts of every runtime keep tool, thinking, tool, thinking, tool in one run', () => {
  const builtIn: Part[] = [
    tool(),
    { type: 'reasoning', text: 'inspect', startedAt: 1, completedAt: 2 },
    tool(),
    { type: 'reasoning', text: 'verify', startedAt: 3, completedAt: 4 },
    tool(),
  ]
  const openAb: Part[] = [
    tool(),
    { type: 'reasoning', text: 'inspect' },
    tool(),
    { type: 'reasoning', text: 'verify' },
    tool(),
  ]

  for (const parts of [builtIn, openAb]) {
    assert.deepEqual(segmentParts(parts, 0, parts.length), [
      { kind: 'toolRun', indices: [0, 1, 2, 3, 4] },
    ])
  }
})

test('the range bounds are respected', () => {
  const parts = [tool(), tool(), tool(), tool()]

  assert.deepEqual(segmentParts(parts, 1, 3), [{ kind: 'toolRun', indices: [1, 2] }])
})

test('a folded turn lifts its plan cards out of the fold, in order', () => {
  const parts: Part[] = [
    { type: 'reasoning', text: 'look around' },
    tool(),
    tool('plan_create'),
    tool('plan_update'),
    tool('database_change_propose'),
    text('Here is the plan.'),
  ]

  assert.deepEqual(foldedTurnLayout(parts, 0, 5), { planIndices: [2, 4], foldHasWork: true })
})

test('a fold that only held a plan has no work left to show', () => {
  const parts: Part[] = [tool('plan_create'), tool('plan_get'), text('Plan ready.')]

  assert.deepEqual(foldedTurnLayout(parts, 0, 2), { planIndices: [0], foldHasWork: false })
})

test('a user decision lifts out of the fold as its card, with or without providers', () => {
  const decision = (input: Record<string, unknown>): Part =>
    ({ ...tool('request_user_decision'), input }) as Part
  const parts: Part[] = [
    tool(),
    decision({ category: 'approval', question: 'Start it?', options: ['Yes', 'No'] }),
    decision({ category: 'integration', question: 'Need Linear', providers: ['linear'] }),
    text('Waiting for you.'),
  ]

  assert.deepEqual(foldedTurnLayout(parts, 0, 3), { planIndices: [1, 2], foldHasWork: true })
})

test('an open question with no result stays a card after the turn, not an interrupted row', () => {
  const question = {
    ...tool('request_user_decision'),
    state: 'input-available',
    input: { category: 'preference', question: 'Which one?', options: ['A', 'B'] },
  } as Part
  const shown = turnDisplayParts([question, text('Waiting for you.')], false)

  assert.equal(shown[0], question)
  assert.deepEqual(foldedTurnLayout(shown, 0, 1), { planIndices: [0], foldHasWork: false })
})

test('a question stored as interrupted is still lifted as its card; a real failure is not', () => {
  const input = { category: 'preference', question: 'Which one?', options: ['A', 'B'] }
  const stored = (errorText: string): Part =>
    ({ ...tool('request_user_decision'), state: 'output-error', errorText, input }) as Part

  assert.deepEqual(foldedTurnLayout([stored('Interrupted before the tool finished.')], 0, 1), {
    planIndices: [0],
    foldHasWork: false,
  })
  assert.deepEqual(foldedTurnLayout([stored('Invalid input')], 0, 1), {
    planIndices: [],
    foldHasWork: true,
  })
})

test('an errored plan call stays in the fold as a tool row', () => {
  const failed: Part = { ...tool('plan_create'), state: 'output-error' } as Part

  assert.deepEqual(foldedTurnLayout([failed, text('Sorry.')], 0, 1), {
    planIndices: [],
    foldHasWork: true,
  })
})

test('a stopped turn shows its unanswered grouped calls as interrupted', () => {
  const pending: Part = { ...tool(), state: 'input-available' } as Part
  const parts: Part[] = [tool(), pending, text('Turn failed.')]
  const shown = turnDisplayParts(parts, false)

  assert.deepEqual(segmentParts(shown, 0, 2), [{ kind: 'toolRun', indices: [0, 1] }])
  assert.equal(shown[1].type === 'tool' && shown[1].state, 'output-error')
  assert.equal(shown[0], parts[0])
  assert.equal(shown[2], parts[2])
})

test('a streaming turn keeps its running calls as they are', () => {
  const parts: Part[] = [tool(), { ...tool(), state: 'input-available' } as Part]

  assert.equal(turnDisplayParts(parts, true), parts)
})

test('a call waiting for approval is left alone after a stop', () => {
  const waiting: Part = { ...tool(), state: 'approval-requested' } as Part

  assert.equal(turnDisplayParts([waiting], false)[0], waiting)
})

test('a stopped turn whose fold only held an unanswered plan_update has no work to show', () => {
  const parts: Part[] = [
    { ...tool('plan_update'), state: 'input-available' } as Part,
    text('Done.'),
  ]

  assert.deepEqual(foldedTurnLayout(turnDisplayParts(parts, false), 0, 1), {
    planIndices: [],
    foldHasWork: false,
  })
})

test('a run opens for an earlier pending approval but not for a failed call', () => {
  const waiting = { ...tool(), state: 'approval-requested' } as ToolPart
  const failed = { ...tool(), output: { stdout: '', exitCode: 1 } } as ToolPart
  const errored = { ...tool(), state: 'output-error' } as ToolPart

  assert.equal(pendingApproval([waiting, tool() as ToolPart]), waiting)
  assert.equal(pendingApproval([failed, errored, tool() as ToolPart]), undefined)
})

test('an artifact card is lifted out of a folded turn to sit under the answer', () => {
  const parts = [text('Making it.'), tool(), tool('render_artifact'), text('Here it is.')]

  assert.deepEqual(foldedTurnLayout(parts, 0, 3), { planIndices: [2], foldHasWork: true })
})

// #4887: a tool-output-error frame whose errorText was not a string crashed the chat
// window, and every Reload replayed the same frame into the same crash.
test('a tool error whose text is not a string marks the call failed instead of throwing', () => {
  const started = applyEvent([], {
    type: 'tool-input-available',
    toolCallId: 'call-1',
    toolName: 'bash',
    input: { command: 'cat missing.txt' },
  })

  for (const errorText of [{ message: 'no such file', code: 2 }, 404, false, ['a', 'b']]) {
    const [part] = applyEvent(started, {
      type: 'tool-output-error',
      toolCallId: 'call-1',
      errorText,
    })

    assert.equal(part.type === 'tool' && part.state, 'output-error')
    assert.equal(part.type === 'tool' && part.errorText, JSON.stringify(errorText))
  }
  const [missing] = applyEvent(started, { type: 'tool-output-error', toolCallId: 'call-1' })

  assert.equal(missing.type === 'tool' && missing.errorText, 'Tool error')
})

test('text deltas after a tool open a new text part and then extend it', () => {
  let parts = applyEvent([tool()], { type: 'text-delta', delta: 'Hel' })

  parts = applyEvent(parts, { type: 'text-delta', delta: 'lo' })
  assert.deepEqual(
    parts.map((part) => part.type),
    ['tool', 'text'],
  )
  assert.equal(parts[1]?.type === 'text' ? parts[1].text : undefined, 'Hello')
})
