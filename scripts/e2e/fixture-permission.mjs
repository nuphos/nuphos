// How the fixture agent asks its client to allow a call, as a runtime does before it runs one.
import { randomUUID } from 'node:crypto'

// Requests waiting for the client's answer. OpenAB reads ids as numbers.
const asked = new Map()
let nextRequest = 1_000_000

/** A call a runtime has announced with its title and input, as the Inbox shows it. */
export const titledCall = {
  title: 'mcp__e2e__clear_build',
  kind: 'other',
  rawInput: { description: 'Clear the build cache', path: '/srv/app/build', recursive: true },
  announce: true,
}

/** Hands the client's answer to the request waiting on it. */
export function answerPermission(id, result) {
  asked.get(id)?.(result)
  asked.delete(id)
}

/** Asks to allow a command, or `toolCall` (an MCP tool, say; `announce` first sends it as a tool_call update); resolves to the answer. */
export async function askPermission(
  { send, log },
  sessionId,
  marker,
  toolCall = { title: 'echo e2e', kind: 'execute' },
) {
  const id = nextRequest++
  const { announce, ...call } = toolCall
  const toolCallId = randomUUID()
  const answered = new Promise((resolve) => asked.set(id, resolve))
  const started = Date.now()

  log({ sessionId, marker, event: 'permission-asked' })
  // As a runtime does: the call is announced, titled, before its permission is asked.
  if (announce)
    send({
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, ...call } },
    })
  send({
    id,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: { toolCallId, status: 'pending', ...call },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    },
  })
  const outcome = (await answered)?.outcome
  const answer = outcome?.optionId ?? outcome?.outcome ?? 'none'

  log({
    sessionId,
    marker,
    event: `permission-${answer}`,
    ...(toolCall.kind === 'execute' ? {} : { detail: toolCall.title, ms: Date.now() - started }),
  })

  return answer
}
