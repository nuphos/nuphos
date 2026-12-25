// How the fixture agent asks its client to allow a call, as a runtime does before it runs one.
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

// Requests waiting for the client's answer. OpenAB reads ids as numbers.
const asked = new Map()
let nextRequest = 1_000_000

/** A call a runtime has announced with its title and input, as the Inbox shows it. */
const titledCall = {
  title: 'mcp__e2e__clear_build',
  kind: 'other',
  rawInput: { description: 'Clear the build cache', path: '/srv/app/build', recursive: true },
  announce: true,
}

const HOST_TOOL = 'mcp__nuphos-tools__local_exec'
const rawInput = { command: 'uname -a' }
const named = (toolName) => ({
  title: HOST_TOOL,
  name: toolName,
  rawInput,
  announce: { title: HOST_TOOL, rawInput, _meta: { claudeCode: { toolName } } },
})

/** Antigravity names every MCP call after its wrapper and puts the tool in the input. */
const wrapped = (ServerName) => ({
  title: 'MCP Tool local_exec',
  name: 'call_mcp_tool',
  rawInput: { ServerName, ToolName: 'local_exec', Arguments: rawInput },
  announce: true,
})

/** CodeBuddy keeps the called name in `_meta`, and asks without a title. */
const codebuddy = (toolName, input = rawInput, title = toolName) => {
  const call = { rawInput: input, _meta: { 'codebuddy.ai/toolName': toolName } }

  return { ...call, announce: { ...call, title, kind: 'other' } }
}

/** It runs a deferred tool, as every MCP tool is by default, through its own wrapper. */
const deferred = (toolName) => codebuddy('DeferExecuteTool', { toolName, params: rawInput })

/** Calls whose title reads like a Nuphos host tool, by what runs: `E2E_PERMISSION_NAMED:<key>`. */
const hostTitledCalls = {
  shell: { ...named('Bash'), kind: 'execute' },
  agent: { ...named('Agent'), kind: 'think' },
  nameless: { title: HOST_TOOL, rawInput, announce: true },
  claude: named(HOST_TOOL),
  antigravity: wrapped('nuphos-tools'),
  otherServer: wrapped('other-server'),
  codebuddy: deferred(HOST_TOOL),
  codebuddyUnannounced: { ...deferred(HOST_TOOL), announce: false },
  codebuddyShell: codebuddy('Bash', rawInput, HOST_TOOL),
  codebuddyOther: deferred('mcp__other-server__local_exec'),
  codebuddyShared: codebuddy('mcp__nuphos_tools__local_exec'),
  unannounced: { title: HOST_TOOL, name: HOST_TOOL, rawInput },
  codex: {
    announce: {
      title: 'mcp.nuphos-tools.local_exec',
      rawInput: { server: 'nuphos-tools', tool: 'local_exec', arguments: rawInput },
    },
  },
}

/** The call a prompt's E2E_PERMISSION asks for; undefined is the plain command. */
export function scriptedCall(text) {
  const key = /E2E_PERMISSION_NAMED:(\w+)/.exec(text)?.[1]

  return text.includes('_TITLED') ? titledCall : hostTitledCalls[key]
}

/** Hands the client's answer to the request waiting on it. */
export function answerPermission(id, result) {
  asked.get(id)?.(result)
  asked.delete(id)
}

/** Asks to allow a command, or `toolCall` (an MCP tool, say; `announce` first sends it, or what it holds, as a tool_call update); resolves to the answer. */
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
  if (announce) {
    const announced = announce === true ? call : announce

    send({
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, ...announced } },
    })
    // A runtime asks a moment later; OpenAB can relay a request sent at once ahead of its update.
    await sleep(100)
  }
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
