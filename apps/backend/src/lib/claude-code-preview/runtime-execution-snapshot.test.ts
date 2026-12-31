import { expect, test } from 'bun:test'

import {
  parseSessionExecutionState,
  parseShownExecutionState,
  withRunChannels,
} from './runtime-execution-snapshot'

import type { SessionExecutionState } from './runtime-execution-snapshot'

test('legacy run-shaped and malformed replies never authorize execution', () => {
  for (const value of [
    { activeRun: { streamId: 'stale' } },
    { state: 'active' },
    { state: 'active', epoch: 'r', revision: -1 },
    { state: 'active', epoch: 'r', revision: '1' },
  ]) {
    expect(() => parseSessionExecutionState(value)).toThrow()
  }
  expect(parseSessionExecutionState({ state: 'dormant' })).toEqual({ state: 'dormant' })
  expect(parseSessionExecutionState({ state: 'idle', epoch: 'r', revision: 10 })).toEqual({
    state: 'idle',
    epoch: 'r',
    revision: 10,
  })
})

function lifecycleSnapshot(tools: unknown[]) {
  return {
    state: 'active',
    epoch: 'r',
    revision: 1,
    schemaVersion: 2,
    phase: 'p',
    label: 'l',
    actions: { send: true, cancel: false, steer: false },
    tools,
  }
}

test('tool entries without a terminal field parse unchanged', () => {
  const snapshot = lifecycleSnapshot([{ id: 't1', status: 'in_progress' }])

  expect(parseSessionExecutionState(snapshot).tools).toEqual([{ id: 't1', status: 'in_progress' }])
})

test('a running terminal with no exit info parses', () => {
  const snapshot = lifecycleSnapshot([
    {
      id: 't1',
      terminal: { terminalId: 'term-1', command: 'ls -la', output: 'a\n', status: 'running' },
    },
  ])

  expect(parseSessionExecutionState(snapshot).tools?.[0]?.terminal).toEqual({
    terminalId: 'term-1',
    command: 'ls -la',
    output: 'a\n',
    status: 'running',
  })
})

test('an exited terminal carries its exit info', () => {
  const snapshot = lifecycleSnapshot([
    {
      id: 't1',
      terminal: {
        terminalId: 'term-1',
        output: 'a\n',
        status: 'exited',
        exit: { exitCode: 0, signal: null },
      },
    },
  ])

  expect(parseSessionExecutionState(snapshot).tools?.[0]?.terminal?.status).toBe('exited')
  expect(parseSessionExecutionState(snapshot).tools?.[0]?.terminal?.exit).toEqual({
    exitCode: 0,
    signal: null,
  })
})

test('a malformed terminal is dropped from its own tool, not the whole snapshot', () => {
  const malformed = [
    { id: 't1', terminal: { status: 'running' } }, // missing terminalId
    { id: 't1', terminal: { terminalId: 'term-1', status: 'paused' } }, // invalid status enum
    { id: 't1', terminal: { terminalId: 'term-1', status: 'running', output: 123 } }, // wrong type
    { id: 't1', terminal: 'term-1' }, // not an object
  ]

  for (const tool of malformed) {
    const parsed = parseSessionExecutionState(lifecycleSnapshot([tool]))

    expect(parsed.tools).toEqual([{ id: 't1' }])
  }
})

test('one malformed terminal does not discard an unrelated live tool', () => {
  const snapshot = lifecycleSnapshot([
    { id: 't1', terminal: { terminalId: 'term-1', status: 'running' } },
    { id: 't2', terminal: { status: 'running' } }, // missing terminalId
  ])
  const parsed = parseSessionExecutionState(snapshot)

  expect(parsed.tools).toEqual([
    { id: 't1', terminal: { terminalId: 'term-1', status: 'running' } },
    { id: 't2' },
  ])
})

test("the agent's slash commands pass through, shaped for a picker", () => {
  const snapshot = {
    ...lifecycleSnapshot([]),
    commands: [
      { name: 'review', description: 'Review the diff', hint: 'branch' },
      { name: 'compact', description: 'Compact the context' },
      { name: 'two words', description: 'not a command name' },
      { name: '<img>', description: 'markup' },
      { description: 'no name' },
      'not an object',
      { name: 'long', description: 'x'.repeat(2_000) },
    ],
  }

  expect(parseSessionExecutionState(snapshot).commands).toEqual([
    { name: 'review', description: 'Review the diff', hint: 'branch' },
    { name: 'compact', description: 'Compact the context' },
    { name: 'long', description: 'x'.repeat(200) },
  ])
})

test('a snapshot without commands, or with a malformed list, has none', () => {
  expect(parseSessionExecutionState(lifecycleSnapshot([])).commands).toBeUndefined()
  expect(
    parseSessionExecutionState({ ...lifecycleSnapshot([]), commands: null }).commands,
  ).toBeUndefined()
  expect(
    parseSessionExecutionState({ ...lifecycleSnapshot([]), commands: 'review' }).commands,
  ).toBeUndefined()
})

test('a repeated name keeps its first entry, and the list stops at 100', () => {
  const many = Array.from({ length: 150 }, (_, index) => ({
    name: `c${String(index)}`,
    description: '',
  }))
  const commands = parseSessionExecutionState({
    ...lifecycleSnapshot([]),
    commands: [
      { name: 'review', description: 'first' },
      { name: 'review', description: 'again' },
      ...many,
    ],
  }).commands

  expect(commands?.[0]).toEqual({ name: 'review', description: 'first' })
  expect(commands?.filter((command) => command.name === 'review')).toHaveLength(1)
  expect(commands).toHaveLength(100)
})

test('only a running turn carries channels, and only those its run recorded', () => {
  const active: SessionExecutionState = { state: 'active', epoch: 'r', revision: 2 }

  expect(withRunChannels(active, { channelIds: ['channel-a'] }).channelIds).toEqual(['channel-a'])
  expect(withRunChannels(active, null).channelIds).toEqual([])
  // A finished turn's snapshot never names a channel, whatever it carried before.
  expect(
    withRunChannels<SessionExecutionState>(
      { state: 'idle', channelIds: ['channel-a'] },
      { channelIds: ['channel-a'] },
    ),
  ).toEqual({ state: 'idle' })
})

test('lastOutcome error messages strip OpenRouter workspace and key management URLs', () => {
  const raw =
    "Internal error: Prompt tokens limit exceeded: 42000 > 12000. To increase, visit https://openrouter.ai/workspaces/example-workspace/keys/0123456789abcdef and adjust the key's total limit"
  const parsed = parseSessionExecutionState({
    ...lifecycleSnapshot([]),
    state: 'idle',
    phase: 'failed',
    lastOutcome: {
      result: null,
      error: {
        code: -32603,
        message: raw,
        data: { code: -32603, message: raw },
      },
    },
  })
  const error = (parsed.lastOutcome as { error: { message: string; data: { message: string } } })
    .error

  for (const message of [error.message, error.data.message]) {
    expect(message).toContain('Prompt tokens limit exceeded: 42000 > 12000.')
    expect(message).toContain('https://openrouter.ai')
    expect(message).not.toContain('example-workspace')
    expect(message).not.toContain('0123456789abcdef')
    expect(message).not.toContain('/workspaces/')
  }
})

const terminalTool = (id: string, output: string) => ({
  id,
  terminal: { terminalId: id, status: 'running', output },
})

const outputsOf = (state: SessionExecutionState) =>
  (state.tools ?? []).map((tool) => tool.terminal?.output ?? '')

test('long terminal output keeps only its end', () => {
  const output = `${'old line\n'.repeat(50_000)}the newest line\n`
  const [shown] = outputsOf(
    parseSessionExecutionState(lifecycleSnapshot([terminalTool('t1', output)])),
  )

  expect(shown!.length).toBeLessThanOrEqual(70_000)
  expect(shown!.length).toBeGreaterThan(60_000)
  expect(output.endsWith(shown!)).toBe(true)
})

test('the terminals of one snapshot share the output limit', () => {
  const tools = Array.from({ length: 8 }, (_, i) => terminalTool(`t${i}`, 'x'.repeat(200_000)))
  const outputs = outputsOf(parseSessionExecutionState(lifecycleSnapshot(tools)))

  expect(outputs.join('').length).toBeLessThanOrEqual(280_000)
  expect(outputs.every((output) => output.length > 0)).toBe(true)
})

test('the output limit also holds for a legacy snapshot', () => {
  const tools = [terminalTool('t1', 'x'.repeat(200_000))]
  const state = parseSessionExecutionState({ state: 'idle', epoch: 'r', revision: 1, tools })

  expect(outputsOf(state)[0]!.length).toBeLessThanOrEqual(70_000)
})

// A runtime may already keep the first 16 KiB and the last 48 KiB around a marker.
test('output a runtime already shortened is left whole', () => {
  const output = `${'h'.repeat(16_384)}\n[… 123456 characters truncated …]\n${'t'.repeat(49_152)}`
  const tools = ['t1', 't2', 't3', 't4'].map((id) => terminalTool(id, output))
  const outputs = outputsOf(parseSessionExecutionState(lifecycleSnapshot(tools)))

  expect(outputs).toEqual([output, output, output, output])
})

// Older runtimes still send a running terminal's output.
test("a key in a running terminal's command or output is redacted", () => {
  const key = `ghp_${'A1b2C3d4'.repeat(5)}`
  const tool = terminalTool('t1', `signed in with\n${key}\nwatching`)
  const [shown] =
    parseShownExecutionState(
      lifecycleSnapshot([
        { ...tool, terminal: { ...tool.terminal, command: `watch --token ${key}` } },
      ]),
    ).tools ?? []

  expect(shown!.terminal!.command).toBe('watch --token [REDACTED:github-token]')
  expect(shown!.terminal!.output).toBe('signed in with\n[REDACTED:github-token]\nwatching')
})

test('a key split by the cut leaves no readable part', () => {
  const key = `ghp_${'A1b2C3d4'.repeat(5)}`
  // The last 70,000 characters start in the middle of the key.
  const output = `${'x'.repeat(200_000)} ${key} ${'y'.repeat(69_980)}`
  const [shown] = outputsOf(
    parseShownExecutionState(lifecycleSnapshot([terminalTool('t1', output)])),
  )

  expect(shown).not.toContain(key.slice(-12))
  expect(shown!.length).toBeLessThanOrEqual(70_000)
})

test('a value whose name is before the cut is still redacted', () => {
  const value = 'fakeFAKE'.repeat(5)
  // The last 70,000 characters start at the value; its name is just before them.
  const output = `${'x'.repeat(200_000)} AWS_SECRET_ACCESS_KEY=\n${value} ${'y'.repeat(69_959)}`
  const [shown] = outputsOf(
    parseShownExecutionState(lifecycleSnapshot([terminalTool('t1', output)])),
  )

  expect(output.slice(-70_000).startsWith(value)).toBe(true)
  expect(shown).not.toContain(value)
})

const lastFailure = (message: string) =>
  (
    parseSessionExecutionState({
      state: 'idle',
      epoch: 'e',
      revision: 1,
      lastOutcome: { error: { message, data: { message } } },
    }).lastOutcome as { error: { message: string; data: { message: string } } }
  ).error

test('a last failure message is masked like the other failure sentences', () => {
  const shown = lastFailure('refused: client_secret=Zq7rT2mK9wX4pL8v')

  expect(JSON.stringify(shown)).not.toContain('Zq7rT2mK9wX4pL8v')
  expect(lastFailure('401 Unauthorized: Incorrect API key provided.').message).toBe(
    '401 Unauthorized: Incorrect API key provided.',
  )
})

test('lastOutcome names the program’s own words only for a failure Nuphos cannot explain', () => {
  const saidFor = (message: string) => {
    const parsed = parseSessionExecutionState({
      ...lifecycleSnapshot([]),
      state: 'idle',
      phase: 'failed',
      lastOutcome: { result: null, error: { code: -32603, message } },
    })

    return (parsed.lastOutcome as { error: { said?: string } }).error.said
  }

  expect(saidFor('**Internal Error** (code: -32603)\nProvider is not configured: acme-cloud')).toBe(
    'Provider is not configured: acme-cloud',
  )
  expect(saidFor('write failed: ENOSPC')).toBeUndefined()
  expect(saidFor('**Internal Error** (code: -32603)\nInternal error')).toBeUndefined()
  expect(saidFor('The Nuphos tools could not start: the bridge exited.')).toBeUndefined()
})
