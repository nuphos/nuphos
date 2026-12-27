import { expect, test } from 'bun:test'

import { deliverOpenAbSessionUpdate } from '@/lib/claude-code-preview/openab-acp-updates'
import { redactStreamedUpdates } from '@/lib/claude-code-preview/streamed-token-redaction'

import { createPreviewToolLog } from './chat-preview-tool-log'
import { handlePreviewToolUpdate, LIVE_OUTPUT_MAX } from './chat-preview-tool-update'

// What codex-acp 1.1.4 sends for a command: the call, a piece per print, the result.
const call = {
  sessionUpdate: 'tool_call',
  toolCallId: 'exec-1',
  title: 'for i in 1 2; do echo tick; done',
  status: 'in_progress',
  rawInput: { command: 'tick' },
}
const piece = (data: string) => ({
  sessionUpdate: 'tool_call_update',
  toolCallId: 'exec-1',
  _meta: { terminal_output: { terminal_id: 'exec-1', data } },
})
const done = {
  sessionUpdate: 'tool_call_update',
  toolCallId: 'exec-1',
  status: 'completed',
  rawOutput: { formatted_output: 'tick 1\n', exit_code: 0 },
}

function stream() {
  const frames: Record<string, unknown>[] = []
  const log = createPreviewToolLog()
  const live = redactStreamedUpdates((update) => {
    if (update.kind !== 'agent') return
    const { update: agent } = update

    if (agent.kind === 'tool' || agent.kind === 'tool-output')
      handlePreviewToolUpdate((frame) => frames.push(frame), log, agent)
  })
  const send = (update: Record<string, unknown>) =>
    deliverOpenAbSessionUpdate({
      cancelledSessions: new Set(),
      pending: [],
      notify: (_sessionId, normalized) => {
        live.deliver(normalized)
      },
      params: { sessionId: 's', update },
    })
  const streamed = () =>
    frames
      .filter((frame) => frame.type === 'tool-output-delta')
      .map((frame) => frame.delta)
      .join('')

  return { send, frames, streamed }
}

test('a running command streams each new piece of its output', () => {
  const { send, frames, streamed } = stream()

  send(call)
  send(piece('tick 1\n'))
  expect(streamed()).toBe('tick 1\n')
  send(piece('tick 2\n'))
  expect(streamed()).toBe('tick 1\ntick 2\n')
  send(done)
  expect(frames.at(-1)?.type).toBe('tool-output-available')
})

test('a key split across pieces never goes out', () => {
  const key = `ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)}`
  const { send, streamed } = stream()

  send(call)
  send(piece(`token ${key.slice(0, 2)}`))
  send(piece(key.slice(2, 11)))
  send(piece(`${key.slice(11)}\nnext\n`))
  send(done)
  expect(streamed()).toContain('token ')
  expect(streamed()).toContain('next\n')
  expect(streamed()).not.toContain(key.slice(0, 11))
  expect(streamed()).not.toContain(key.slice(11))
})

test('live output stops at its size limit and says so', () => {
  const { send, streamed } = stream()

  send(call)
  for (let i = 0; i < 100; i++) send(piece(`${'x'.repeat(999)}\n`))
  const printed = `${'x'.repeat(999)}\n`.repeat(100)

  expect(streamed()).toBe(`${printed.slice(0, LIVE_OUTPUT_MAX)}\n[live output limit reached]\n`)
})
