import { expect, test } from 'bun:test'

import { parseSessionExecutionState } from './runtime-execution-snapshot'

test('a snapshot too large to keep whole still says what the session is doing', () => {
  const big = 'x'.repeat(600_000)
  const actions = { send: false, cancel: true, steer: false }
  const parsed = parseSessionExecutionState({
    schemaVersion: 2,
    epoch: 'runtime',
    revision: 3,
    state: 'active',
    phase: 'working',
    label: 'Working…',
    actions,
    tools: [{ id: 't0', title: big }],
    providerDetails: { text: big },
    requests: [
      { waitId: 'w', kind: 'permission', createdAt: 1, toolCall: { title: 'run', input: big } },
    ],
  })

  expect(parsed).toMatchObject({ state: 'active', revision: 3, phase: 'working', actions })
  expect(parsed.requests).toMatchObject([
    { waitId: 'w', kind: 'permission', toolCall: { title: 'run' } },
  ])
  expect(parsed.requests![0]!.toolCall!.input).toEqual({
    truncated: `input: ${'x'.repeat(1_993)}… [truncated]`,
  })
  expect(parsed.tools).toEqual([])
  expect(parsed.cutFrom).toBeGreaterThan(1_800_000)
  expect(JSON.stringify(parsed).length).toBeLessThan(10_000)
})

test('terminal output at its limit leaves a snapshot whole', () => {
  const tools = Array.from({ length: 4 }, (_, i) => ({
    id: `t${i}`,
    terminal: { terminalId: `term${i}`, status: 'running', output: 'y'.repeat(200_000) },
  }))
  const parsed = parseSessionExecutionState({
    epoch: 'runtime',
    revision: 1,
    state: 'active',
    tools,
  })

  expect(parsed.cutFrom).toBeUndefined()
  expect(parsed.tools).toHaveLength(4)
})

const approval = (input: unknown) =>
  parseSessionExecutionState({
    epoch: 'runtime',
    revision: 1,
    state: 'active',
    providerDetails: { text: 'x'.repeat(600_000) },
    requests: [{ waitId: 'w', kind: 'permission', createdAt: 1, toolCall: { input } }],
  }).requests![0]!.toolCall!.input

test('an approval in a cut snapshot still shows what would run', () => {
  const short = { command: 'rm -rf build' }

  expect(approval(short)).toEqual(short)
  const shown = approval({ content: 'y'.repeat(600_000), command: 'rm -rf build' })

  expect(shown).toEqual({
    truncated: expect.stringContaining('command: rm -rf build\ncontent: yy'),
  })
  expect(shown).toEqual({ truncated: expect.stringMatching(/… \[truncated\]$/) })
})

test('the cut of a long input does not leave part of a key', () => {
  const key = `AKIA${'Q7'.repeat(8)}`
  const shown = approval({ command: `${'a '.repeat(1_992)}${key}${' b'.repeat(300_000)}` })

  expect(JSON.stringify(shown)).toContain('a a a')
  expect(JSON.stringify(shown)).not.toContain('AKIA')
})

test('requests that fit without the rest are kept as they are', () => {
  const requests = [
    {
      waitId: 'c',
      kind: 'client-tool',
      createdAt: 1,
      clientTool: { toolName: 'port_forward_start', streamId: 's', input: { port: 80 } },
    },
    {
      waitId: 'p',
      kind: 'permission',
      createdAt: 2,
      toolCall: { title: 'run', input: { command: 'y'.repeat(5_000) } },
    },
  ]
  const parsed = parseSessionExecutionState({
    epoch: 'runtime',
    revision: 1,
    state: 'active',
    providerDetails: { text: 'x'.repeat(600_000) },
    requests,
  })

  expect(parsed.cutFrom).toBeGreaterThan(600_000)
  expect(parsed.requests).toEqual(requests)
})

test('a shortened client tool request keeps what says who runs it, and no partial input', () => {
  const request = (waitId: string, input: unknown) => ({
    waitId,
    kind: 'client-tool',
    createdAt: 1,
    clientTool: { toolName: 'port_forward_start', streamId: 's', input },
  })
  const parsed = parseSessionExecutionState({
    epoch: 'runtime',
    revision: 1,
    state: 'active',
    requests: [request('small', { port: 80 }), request('large', { body: 'x'.repeat(600_000) })],
  })

  expect(parsed.requests![0]).toEqual(request('small', { port: 80 }))
  expect(parsed.requests![1]!.clientTool).toEqual({ toolName: 'port_forward_start', streamId: 's' })
})

test('only the parser says a snapshot was cut', () => {
  const parsed = parseSessionExecutionState({
    epoch: 'runtime',
    revision: 1,
    state: 'active',
    cutFrom: 'from the runtime',
  })

  expect(parsed.cutFrom).toBeUndefined()
})

test('a long field that is mostly a secret does not empty what an approval shows', () => {
  const edge = (side: string) => `-----${side} PRIVATE KEY-----`
  const secret = `${edge('BEGIN')}\n${'A1b2'.repeat(3_000)}\n${edge('END')}`
  const body = `${secret} ${'word '.repeat(120_000)}`

  for (const input of [
    { command: 'deploy prod', content: body },
    { command: `deploy prod ${body}` },
  ]) {
    const shown = JSON.stringify(approval(input))

    expect(shown).toContain('command: deploy prod')
    expect(shown).not.toContain('A1b2')
  }
})

test('a shortened request keeps whole what is within its limit', () => {
  const title = 't'.repeat(300)
  const input = { command: 'echo "ok"\n'.repeat(180) }
  const request = { waitId: 'w', kind: 'permission', createdAt: 1, toolCall: { title, input } }
  const other = {
    waitId: 'o',
    kind: 'permission',
    createdAt: 2,
    toolCall: { input: 'x'.repeat(600_000) },
  }
  const parsed = parseSessionExecutionState({
    epoch: 'runtime',
    revision: 1,
    state: 'active',
    requests: [request, other],
  })

  expect(parsed.requests![0]).toEqual(request)
})

test('the largest shortened snapshot stays under the limit', () => {
  const big = '\u0001'.repeat(3_000)
  const request = {
    waitId: big,
    kind: big,
    label: big,
    ref: big,
    createdAt: 1,
    clientTool: { toolName: big, streamId: big, input: 'x'.repeat(1_990) },
    toolCall: { title: big, input: big },
  }
  const parsed = parseSessionExecutionState({
    epoch: big,
    revision: 1,
    state: 'active',
    phase: big,
    label: big,
    providerState: big,
    providerEpoch: big,
    operation: big,
    commands: Array.from({ length: 100 }, (_, i) => ({
      name: `c${i}`,
      description: big,
      hint: big,
    })),
    requests: Array.from({ length: 100 }, () => request),
  })

  expect(JSON.stringify(parsed).length).toBeLessThan(512 * 1024)
})
