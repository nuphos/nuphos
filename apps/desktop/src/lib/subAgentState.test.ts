import assert from 'node:assert/strict'
import { test } from 'node:test'

import { gutterDot, rowDot, subAgentState } from './subAgentState.ts'

import type { RuntimeExecution } from './runtimeExecution.ts'
import type { AgentInputRequest } from '../api/agent-types.ts'

const turn: RuntimeExecution = { state: 'active' }
const background: RuntimeExecution = { state: 'idle', schemaVersion: 2, phase: 'background_tools' }
const idle: RuntimeExecution = { state: 'idle' }
const stopped: RuntimeExecution = { state: 'interrupted' }
const disconnected: RuntimeExecution = { state: 'disconnected' }

function request(status: AgentInputRequest['status']): AgentInputRequest {
  return {
    id: 'q1',
    category: 'preference',
    question: 'Which region?',
    askedAt: '2026-10-29T00:00:00Z',
    status,
  }
}

test('an open question makes a sub-agent wait, even while it runs', () => {
  assert.equal(subAgentState({ inputRequests: [request('open')] }, idle), 'waiting')
  assert.equal(subAgentState({ inputRequests: [request('open')] }, turn), 'waiting')
})

test('a turn held on a tool approval waits, so its row is found without opening it', () => {
  const approving: RuntimeExecution = {
    ...turn,
    requests: [{ waitId: 'w1', kind: 'agent-permission', ref: 'tool-1', createdAt: 1 }],
  }

  assert.equal(subAgentState({}, approving), 'waiting')
  assert.equal(rowDot({ parentSessionId: 'parent' }, approving, false), 'waiting')
})

test('a running turn or background work runs', () => {
  assert.equal(subAgentState({}, turn), 'running')
  assert.equal(subAgentState({}, background), 'running')
})

test('answered questions, idle, stopped, disconnected and unknown runtimes are done', () => {
  assert.equal(subAgentState({ inputRequests: [request('answered')] }, idle), 'done')
  assert.equal(subAgentState({}, stopped), 'done')
  assert.equal(subAgentState({}, disconnected), 'done')
  assert.equal(subAgentState({}, undefined), 'done')
})

test('a thread ignores its unread state, whatever it is doing', () => {
  const thread = { parentSessionId: 'parent' }

  assert.equal(rowDot(thread, idle, true), null)
  assert.equal(rowDot(thread, undefined, true), null)
  assert.equal(rowDot(thread, { ...idle, phase: 'stopped' }, true), null)
  assert.equal(rowDot(thread, turn, true), null)
  assert.equal(rowDot(thread, background, true), null)
  assert.equal(rowDot(thread, { ...idle, phase: 'failed' }, true), null)
})

test('a thread with an open question has a dot, read or not', () => {
  const waiting = { parentSessionId: 'parent', inputRequests: [request('open')] }

  assert.equal(rowDot(waiting, idle, true), 'waiting')
  assert.equal(rowDot(waiting, idle, false), 'waiting')
  assert.equal(rowDot({ ...waiting, inputRequests: [request('answered')] }, idle, true), null)
})

test('a top level chat has a dot while it is unread', () => {
  assert.equal(rowDot({}, idle, true), 'unread')
  assert.equal(rowDot({}, undefined, true), 'unread')
  assert.equal(rowDot({}, idle, false), null)
  assert.equal(rowDot({ inputRequests: [request('open')] }, idle, false), null)
})

test("a row's gutter shows its own dot, else a folded child's, and only on conversation rows", () => {
  const row = { key: 'agent-session:a' }

  assert.equal(gutterDot({ ...row, dot: 'unread' }, [{ dot: 'waiting' }]), 'unread')
  assert.equal(gutterDot(row, [{ dot: null }, { dot: 'waiting' }]), 'waiting')
  assert.equal(gutterDot(row, []), null)
  assert.equal(gutterDot({ key: 'agents', dot: 'unread' }, []), undefined)
})

const snoozed = (snoozedUntil: string) => ({
  inputRequests: [{ ...request('open'), snoozedUntil }],
})

test('a question snoozed to a time still to come does not make a sub-agent wait until then', () => {
  assert.equal(subAgentState(snoozed('2999-01-01T09:00:00Z'), turn), 'running')
  assert.equal(
    rowDot({ parentSessionId: 'parent', ...snoozed('2999-01-01T09:00:00Z') }, idle, false),
    null,
  )
  assert.equal(subAgentState(snoozed('2026-01-01T09:00:00Z'), idle), 'waiting')
})
