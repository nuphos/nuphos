import { randomUUID } from 'node:crypto'

export const pieces = (text, size) => text.match(new RegExp(`[^]{1,${String(size)}}`, 'gu'))

// The forms in which a runtime appends the output of a command that still runs.
const FORMS = [
  (data) => ({ terminal_output: { terminal_id: 'e2e-live', data } }),
  (data) => ({ terminal_output_delta: data }),
  (data) => ({ terminal_output_delta: { terminal_id: 'e2e-live', data } }),
]

// One command for each form, which prints `text` in pieces while it runs.
export function liveOutput({ send, sessionId, text }) {
  for (const form of FORMS) {
    const toolCallId = randomUUID()
    const update = (fields) =>
      send({
        method: 'session/update',
        params: { sessionId, update: { toolCallId, ...fields } },
      })

    update({
      sessionUpdate: 'tool_call',
      title: 'Bash',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'tail deploy.log' },
    })
    for (const piece of pieces(text, 48))
      update({ sessionUpdate: 'tool_call_update', _meta: form(piece) })
    update({ sessionUpdate: 'tool_call_update', status: 'completed' })
  }
}
