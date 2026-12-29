/* eslint-disable sonarjs/no-internal-api-use -- Regression tests exercise the exact pinned adapter bundle patched in the runtime image. */
/* eslint-disable require-atomic-updates -- Each test owns its isolated session and controls the SDK stream. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ClaudeAcpAgent } from '../image/claude-agent-acp/node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js'
import { Pushable } from '../image/claude-agent-acp/node_modules/@agentclientprotocol/claude-agent-acp/dist/utils.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))

async function until(predicate) {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return
    await tick()
  }
  assert.ok(predicate(), 'adapter did not reach expected state')
}
const result = (uuid, overrides = {}) => ({
  type: 'result',
  subtype: 'success',
  stop_reason: 'end_turn',
  is_error: false,
  result: '',
  errors: [],
  duration_ms: 0,
  duration_api_ms: 0,
  num_turns: 1,
  total_cost_usd: 0,
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  },
  modelUsage: {},
  permission_denials: [],
  uuid: randomUUID(),
  session_id: 'test-session',
  user_message_uuid: uuid,
  origin: { kind: 'human' },
  ...overrides,
})
const idle = { type: 'system', subtype: 'session_state_changed', state: 'idle' }

function harness(t, owedTrailingIdles = 0) {
  const updates = [],
    errors = [],
    settled = []
  const agent = new ClaudeAcpAgent(
    {
      sessionUpdate: async (u) => {
        updates.push(u)
      },
    },
    { log: () => {}, error: (e) => errors.push(String(e)) },
  )
  const input = new Pushable(),
    output = new Pushable()
  const turn = {
    promptUuid: 'original',
    settled: false,
    resolve: (r) => settled.push(r),
    reject: (e) => settled.push(e),
  }
  const session = {
    cancelled: false,
    cwd: '/test',
    titles: { onTurnEnd: async () => {}, onAssistantText: () => {} },
    modes: { currentModeId: 'default', availableModes: [] },
    models: { currentModelId: 'default', availableModels: [] },
    modelInfos: [],
    settingsManager: { dispose() {}, getSettings: () => ({}) },
    accumulatedUsage: {
      inputTokens: 0,
      outputTokens: 0,
      cachedReadTokens: 0,
      cachedWriteTokens: 0,
    },
    accumulatedModelUsage: {},
    lastModelUsageReading: {},
    configOptions: [],
    abortController: new AbortController(),
    cancelController: new AbortController(),
    contextWindowSize: 200000,
    taskState: new Map(),
    toolUseCache: {},
    emittedToolCalls: new Set(),
    liveBackgroundTasks: new Map(),
    owedTrailingIdles,
    messageIdToUuid: new Map(),
    sessionFailureState: { epoch: randomUUID(), revisions: new Map(), active: new Map() },
    fileChangeReportRequestIds: new Set(),
    turnQueue: [turn],
    activeTurn: turn,
    input,
    query: Object.assign(output[Symbol.asyncIterator](), { close() {}, interrupt: async () => {} }),
  }

  agent.sessions['test-session'] = session
  const consumer = agent.runConsumer(session, { sessionId: 'test-session' })

  t.after(async () => {
    output.end()
    await consumer
    assert.deepEqual(errors, [])
  })

  return {
    agent,
    session,
    turn,
    settled,
    updates,
    output,
    async steer() {
      assert.deepEqual(
        await agent.steer({ sessionId: 'test-session', prompt: [{ type: 'text', text: 'steer' }] }),
        { outcome: 'injected' },
      )

      return (await input[Symbol.asyncIterator]().next()).value.uuid
    },
    async emit(message) {
      output.push(message)
      await tick()
      await tick()
    },
  }
}

test('a stamped steer result completes despite stale idle debt and no replayed echo', async (t) => {
  const h = harness(t, 3),
    id = await h.steer()

  await h.emit(result(id))
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].stopReason, 'end_turn')
  assert.equal(h.settled[0].usage.inputTokens, 10)
  assert.equal(h.session.activeTurn, null)
  await h.emit(idle)
  assert.equal(h.settled.length, 1)
})

test('interrupted and older steer results cannot finish the latest steer', async (t) => {
  const h = harness(t),
    first = await h.steer(),
    latest = await h.steer()

  await h.emit(result('original', { stop_reason: 'tool_use' }))
  await h.emit(result(first))
  assert.equal(h.settled.length, 0)
  await h.emit(result(latest))
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].usage.inputTokens, 30)
})

test('autonomous results with a matching stamp do not settle a user turn', async (t) => {
  const h = harness(t),
    id = await h.steer()

  await h.emit(result(id, { origin: { kind: 'task-notification' } }))
  assert.equal(h.settled.length, 0)
  await h.emit(result(id))
  await until(() => h.settled.length === 1)
})

test('legacy unstamped results still await the replayed steer echo and idle', async (t) => {
  const h = harness(t),
    id = await h.steer()

  await h.emit({
    type: 'user',
    uuid: id,
    isReplay: true,
    message: { role: 'user', content: [] },
    parent_tool_use_id: null,
  })
  await h.emit(result())
  assert.equal(h.settled.length, 0)
  await h.emit(idle)
  await until(() => h.settled.length === 1)
})

test('a steered turn settles when a followup cycle shares its only idle', async (t) => {
  const h = harness(t),
    id = await h.steer()

  await h.emit({
    type: 'user',
    uuid: id,
    isReplay: true,
    message: { role: 'user', content: [] },
    parent_tool_use_id: null,
  })
  await h.emit(result('original'))
  await h.emit(result(undefined, { origin: { kind: 'task-notification' } }))
  assert.equal(h.settled.length, 0)
  await h.emit(idle)
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].stopReason, 'end_turn')
})

test('owed idle debt cannot settle a steer before its answer arrives', async (t) => {
  const h = harness(t, 1),
    id = await h.steer()

  await h.emit(result('original', { stop_reason: 'tool_use' }))
  await h.emit({
    type: 'user',
    uuid: id,
    isReplay: true,
    message: { role: 'user', content: [] },
    parent_tool_use_id: null,
  })
  await h.emit(idle)
  assert.equal(h.settled.length, 0)
  await h.emit(result('original'))
  await h.emit(idle)
  await until(() => h.settled.length === 1)
})

test('matching results retain the native background-subagent hold', async (t) => {
  const h = harness(t),
    id = await h.steer()

  h.turn.spawnedTaskIds = new Set(['task'])
  h.session.liveBackgroundTasks.set('task', { isSubagent: true })
  await h.emit(result(id))
  assert.equal(h.settled.length, 0)
  assert.equal(h.turn.deferredSettle.stopReason, 'end_turn')
  h.session.liveBackgroundTasks.delete('task')
  await h.emit(idle)
  await until(() => h.settled.length === 1)
})

test('the completed steer trailing idle does not fail the next active turn', async (t) => {
  const h = harness(t),
    id = await h.steer()

  await h.emit(result(id))
  await until(() => h.settled.length === 1)
  const next = {
    promptUuid: 'next',
    settled: false,
    resolve: () => assert.fail('next turn ended early'),
    reject: () => assert.fail('next turn failed early'),
  }

  h.session.activeTurn = next
  h.session.turnQueue = [next]
  await h.emit(idle)
  assert.equal(next.settled, false)
  h.session.activeTurn = null
  h.session.turnQueue = []
})

test('matching steer result preserves max-token termination rather than inventing success', async (t) => {
  const h = harness(t),
    id = await h.steer()

  await h.emit(result(id, { stop_reason: 'max_tokens' }))
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].stopReason, 'max_tokens')
})

test('a newer steer arriving while a matched result is being published retains ownership', async (t) => {
  const h = harness(t),
    first = await h.steer()

  await h.emit({
    type: 'assistant',
    uuid: randomUUID(),
    parent_tool_use_id: null,
    message: {
      role: 'assistant',
      model: 'test-model',
      usage: result(first).usage,
      content: [{ type: 'text', text: 'answer' }],
      stop_reason: 'end_turn',
    },
  })
  let latest

  h.agent.client.sessionUpdate = async ({ update }) => {
    if (update.sessionUpdate === 'usage_update' && update.cost && !latest) latest = await h.steer()
  }
  await h.emit(result(first))
  assert.ok(latest)
  assert.equal(h.settled.length, 0)
  await h.emit(result(latest))
  await until(() => h.settled.length === 1)
})

test('compaction is a step that ends, not reply text', async (t) => {
  const h = harness(t)
  const status = (fields) => ({
    type: 'system',
    subtype: 'status',
    session_id: 'test-session',
    uuid: randomUUID(),
    ...fields,
  })

  // Claude Code may say "compacting" more than once before the result: still one step.
  for (const outcome of ['success', 'failed']) {
    await h.emit(status({ status: 'compacting' }))
    await h.emit(status({ status: 'compacting' }))
    await h.emit(status({ status: null, compact_result: outcome, compact_error: 'too long' }))
  }
  const updates = h.updates.map(({ update }) => update)

  assert.deepEqual(
    updates.filter((u) => u.sessionUpdate === 'agent_message_chunk'),
    [],
  )
  assert.deepEqual(
    updates.map((u) => [u.sessionUpdate, u.title, u.status]),
    [
      ['tool_call', 'Context compacting', 'in_progress'],
      ['tool_call_update', 'Context compacted', 'completed'],
      ['tool_call', 'Context compacting', 'in_progress'],
      ['tool_call_update', 'Context compaction failed', 'failed'],
    ],
  )
  assert.equal(updates[0].toolCallId, updates[1].toolCallId)
  assert.notEqual(updates[0].toolCallId, updates[2].toolCallId)
  assert.equal(updates[3].rawOutput, 'too long')
})

// What Claude Code 2.1.358 sends when a few large messages fill the context: an
// attempt that does nothing, then a full compaction or simply the next answer.
const compaction = (fields) => ({
  type: 'system',
  subtype: 'status',
  session_id: 'test-session',
  uuid: randomUUID(),
  ...fields,
})
const emptyAttempt = [
  compaction({ status: 'compacting' }),
  compaction({ status: null, compact_result: 'failed', compact_error: 'too_few_groups' }),
]
const compacted = [
  compaction({ status: 'compacting' }),
  compaction({ status: null, compact_result: 'success' }),
]
const compactionSteps = (h) =>
  h.updates
    .map(({ update }) => update)
    .filter((u) => u._meta?.contextCompaction)
    .map((u) => [u.toolCallId, u.title])
const compactedStep = [
  [`compaction-${compacted[0].uuid}`, 'Context compacting'],
  [`compaction-${compacted[0].uuid}`, 'Context compacted'],
]

test('compaction that falls back to a full summary is one step', async (t) => {
  const h = harness(t)
  for (const message of [...emptyAttempt, ...compacted]) await h.emit(message)
  assert.deepEqual(compactionSteps(h), compactedStep)
})

test('a compaction attempt that does nothing is no step, in its turn or the next', async (t) => {
  const h = harness(t)
  for (const message of [...emptyAttempt, result('original'), idle]) await h.emit(message)
  await until(() => h.settled.length === 1)
  assert.deepEqual(compactionSteps(h), [])

  for (const message of compacted) await h.emit(message)
  assert.deepEqual(compactionSteps(h), compactedStep)
})

test('a running compaction shows before it ends', async (t) => {
  const h = harness(t)
  await h.emit(compacted[0])
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.deepEqual(compactionSteps(h), compactedStep.slice(0, 1))
  await h.emit(compacted[1])
  assert.deepEqual(compactionSteps(h), compactedStep)
})

test('a forced cancel just after a compaction starts still ends the turn', async (t) => {
  const h = harness(t)
  h.agent.forceCancelGraceMs = 100
  h.agent.logger.error = () => {}
  await h.emit(compacted[0])
  await h.agent.cancel({ sessionId: 'test-session' })
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(h.settled[0]?.stopReason, 'cancelled')
})

// Claude Code folds a prompt sent while it runs a turn of its own (a background
// task finished) into that turn. The result keeps the task-notification origin
// but names the prompt, so it is the prompt's answer: settle or fail it there.
const usageLimit = {
  type: 'assistant',
  uuid: randomUUID(),
  parent_tool_use_id: null,
  error: 'rate_limit',
  message: {
    role: 'assistant',
    model: '<synthetic>',
    usage: result().usage,
    content: [{ type: 'text', text: "You've hit your session limit · resets 11:10am (UTC)" }],
    stop_reason: 'stop_sequence',
  },
}

test('a prompt folded into a task-notification turn fails there on a usage limit', async (t) => {
  const h = harness(t)

  await h.emit(usageLimit)
  await h.emit(
    result('original', {
      origin: { kind: 'task-notification' },
      is_error: true,
      result: usageLimit.message.content[0].text,
      user_message_uuids: ['original'],
    }),
  )
  await h.emit(idle)
  await until(() => h.settled.length === 1)
  // The backend reads this -32603 notice as a usage limit and falls back.
  assert.equal(h.settled[0].code, -32603)
  assert.equal(h.settled[0].message, `Internal error: ${usageLimit.message.content[0].text}`)
})

test('an answer that quotes the sign-in prompt is not a sign-out', async (t) => {
  const h = harness(t)
  const text = 'The log has no 401 and no `Please run /login`.'

  await h.emit({
    type: 'assistant',
    message: {
      id: 'msg-quote',
      model: 'claude-sonnet-5-5',
      role: 'assistant',
      usage: result().usage,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
    },
    parent_tool_use_id: null,
    uuid: randomUUID(),
    session_id: 'test-session',
  })
  await h.emit(result('original', { result: text }))
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].stopReason, 'end_turn')
})

test('a signed-out turn still asks the client to sign in', async (t) => {
  const h = harness(t)
  const text = 'Not logged in · Please run /login'

  await h.emit({
    type: 'assistant',
    error: 'authentication_failed',
    message: {
      id: 'msg-login',
      model: '<synthetic>',
      role: 'assistant',
      usage: result().usage,
      content: [{ type: 'text', text }],
      stop_reason: 'stop_sequence',
    },
    parent_tool_use_id: null,
    uuid: randomUUID(),
    session_id: 'test-session',
  })
  await h.emit(
    result('original', {
      is_error: true,
      result: text,
      stop_reason: 'stop_sequence',
      terminal_reason: 'api_error',
    }),
  )
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].code, -32000)
})

test('an error result that asks to sign in fails the turn as a sign-out', async (t) => {
  const h = harness(t)

  await h.emit(
    result('original', {
      is_error: true,
      result: 'Not logged in · Please run /login',
      stop_reason: 'stop_sequence',
      terminal_reason: 'api_error',
    }),
  )
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].code, -32000)
})

test('a prompt folded into a task-notification turn completes with its result', async (t) => {
  const h = harness(t)

  await h.emit(result('original', { origin: { kind: 'task-notification' } }))
  await h.emit(idle)
  await until(() => h.settled.length === 1)
  assert.equal(h.settled[0].stopReason, 'end_turn')
})

// The usage baseline the adapter's real createSession gives a session, with the
// SDK query stubbed so no CLI, model or login is used.
async function createdUsageBaseline(t, creationOpts) {
  const target = new URL(
    '../image/claude-agent-acp/node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js',
    import.meta.url,
  )
  const instrumented = new URL(`./nuphos-usage-baseline-${process.pid}-${randomUUID()}.js`, target)
  const source = readFileSync(target, 'utf8')
  const anchor = 'q = query({ prompt: input,'
  assert.equal(source.split(anchor).length, 2)
  writeFileSync(instrumented, source.replace(anchor, 'q = globalThis.nuphosQuery({ prompt: input,'))
  const home = mkdtempSync(join(tmpdir(), 'nuphos-usage-baseline-'))
  const previousHome = process.env.HOME
  process.env.HOME = home
  t.after(() => {
    process.env.HOME = previousHome
    delete globalThis.nuphosQuery
    rmSync(instrumented)
    rmSync(home, { recursive: true, force: true })
  })
  const stub = {
    initializationResult: async () => ({
      models: [{ value: 'default', displayName: 'Default', description: '' }],
      commands: [],
      agents: [],
    }),
    close() {},
    [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
  }
  globalThis.nuphosQuery = () =>
    new Proxy(stub, { get: (o, k) => (k in o ? o[k] : async () => ({})) })
  const { ClaudeAcpAgent: Agent } = await import(instrumented.href)
  const agent = new Agent({ sessionUpdate: async () => {} }, { log() {}, error() {} })
  const { sessionId } = await agent.createSession({ cwd: home, mcpServers: [] }, creationOpts)
  const session = agent.sessions[sessionId]
  session.settingsManager.dispose() // its settings file watchers would keep the test alive
  return session.lastModelUsageReading
}

test('a new session measures usage from zero', async (t) => {
  assert.deepEqual(await createdUsageBaseline(t, {}), {})
})

test('a resumed session has no usage baseline until its first result', async (t) => {
  assert.equal(await createdUsageBaseline(t, { resume: randomUUID() }), undefined)
})

test('the first turn after a resume counts its own usage, not the restored running total', async (t) => {
  const h = harness(t)
  // Claude Code restores `modelUsage` from the transcript into the first result.
  h.session.lastModelUsageReading = await createdUsageBaseline(t, { resume: randomUUID() })
  const restored = {
    inputTokens: 900,
    outputTokens: 90,
    cacheReadInputTokens: 800_000_000,
    cacheCreationInputTokens: 9_000_000,
  }

  await h.emit({
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: randomUUID(),
    session_id: 'test-session',
    message: {
      id: 'msg-1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: 'hi' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  })
  await h.emit(
    result('original', {
      modelUsage: { 'claude-opus-5-5': restored, 'claude-haiku-5-5': restored },
    }),
  )
  await h.emit(idle)
  await until(() => h.settled.length === 1)
  assert.deepEqual(
    h.settled[0]._meta.quota.model_usage.map(({ model, token_count }) => ({
      model,
      input: token_count.inputTokens,
      cached: token_count.cachedInputTokens,
    })),
    [{ model: 'claude-opus-5-5', input: 10, cached: 0 }],
  )
  // The restored total is the baseline the next result is measured from.
  assert.equal(h.session.lastModelUsageReading['claude-opus-5-5'].cachedReadTokens, 800_000_000)
})
