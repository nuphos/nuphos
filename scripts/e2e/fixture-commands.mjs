// Session updates a prompt's markers ask for, sent before the turn goes on.
import { randomUUID } from 'node:crypto'

import { liveOutput, pieces } from './fixture-live-output.mjs'
import { toolsServer } from './fixture-mcp.mjs'
import { shellKey } from './fixture-shell-key.mjs'

export function scriptedUpdates({ send, sessionId, text }) {
  if (text.includes('E2E_COMMANDS')) listCommands({ send, sessionId })
  if (text.includes('E2E_LONG')) longReply({ send, sessionId })
  if (text.includes('E2E_TOOLS')) toolCards({ send, sessionId })
  if (text.includes('E2E_PRINTED_KEY')) printedKey({ send, sessionId })
  if (text.includes('E2E_SHELL_KEY')) shellKey({ send, sessionId })
  const trigger = /E2E_TRIGGER_CARD:([\da-f]{24})/.exec(text)?.[1]

  if (trigger) triggerCard({ send, sessionId, trigger })
  if (text.includes('E2E_STEP:')) workSteps({ send, sessionId, text })
  if (text.includes('E2E_PLAIN_STEP')) plainStep({ send, sessionId, text })
}

const describedSteps = (text) => [...text.matchAll(/E2E_(LAZY_)?STEP:([^|]+)\|/g)]
// A chat reads its Bot's state every AGENT_SESSIONS_POLL_MS (10 s), so a step shorter
// than that may pass between two readings and never reach the bubble. Every step here,
// and the quiet after it, outlasts that reading.
const STEP_RUNS = 12_000
const stepStarts = (index) => 4_000 + index * 24_000

// `E2E_PLAIN_STEP` (#5087): a call the runtime does not describe, started after the
// described ones have finished, so the chat's line is seen keeping the sentence the
// call before it said rather than dropping back to thinking.
function plainStep({ send, sessionId, text }) {
  const toolCallId = randomUUID()

  setTimeout(
    () =>
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            toolCallId,
            sessionUpdate: 'tool_call',
            title: 'Edit',
            kind: 'edit',
            status: 'in_progress',
            rawInput: { file_path: 'apps/desktop/src/components/channels/ChannelTyping.tsx' },
          },
        },
      }),
    stepStarts(describedSteps(text).length) + STEP_RUNS,
  )
}

// `E2E_STEP:<words>|` (#5087): MCP calls that say what they are for, one per part, each
// running a while and ending before the next starts. Timed, so a held turn shows them pass.
// `E2E_LAZY_STEP:<words>|` sends the call as Antigravity does, its arguments one level down.
function workSteps({ send, sessionId, text }) {
  for (const [index, match] of describedSteps(text).entries()) {
    const toolCallId = randomUUID()
    const update = (fields, at) =>
      setTimeout(
        () =>
          send({
            method: 'session/update',
            params: { sessionId, update: { toolCallId, ...fields } },
          }),
        at,
      )
    const started = stepStarts(index)

    const words = { description: match[2].trim() }

    update(
      {
        sessionUpdate: 'tool_call',
        status: 'in_progress',
        ...(match[1]
          ? {
              title: 'MCP Tool channel_read',
              kind: 'execute',
              rawInput: { ServerName: 'nuphos-tools', ToolName: 'channel_read', Arguments: words },
            }
          : { title: 'mcp__nuphos-tools__channel_read', kind: 'other', rawInput: words }),
      },
      started,
    )
    // Over before the next one starts: in that quiet the words it said stand.
    update({ sessionUpdate: 'tool_call_update', status: 'completed' }, started + STEP_RUNS)
  }
}

// E2E_TRIGGER_CARD:<id>: the agent changes that Trigger with the triggers skill's script,
// so the chat shows the Trigger's card (#4293).
function triggerCard({ send, sessionId, trigger }) {
  const toolCallId = randomUUID()
  const update = (fields) =>
    send({ method: 'session/update', params: { sessionId, update: { toolCallId, ...fields } } })

  update({
    sessionUpdate: 'tool_call',
    title: 'Bash',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: `bash trigger-api.sh team PATCH ${trigger} @trigger.json` },
  })
  update({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    rawOutput: { stdout: JSON.stringify({ id: trigger, triggerType: 'cron' }) },
  })
}

/** One streamed piece of the agent's reply. */
const textChunk = ({ send, sessionId, text, sessionUpdate = 'agent_message_chunk' }) =>
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate, content: { type: 'text', text } },
    },
  })

// E2E_PRINTED_KEY: a tool prints a fake AWS secret key and session token, as `cat
// ~/.aws/credentials` would (#4750). The values are built here so no key-shaped text is committed.
export const PRINTED_SECRET = 'e2eFakeSecret0'.repeat(3)
export const PRINTED_SESSION = `IQoJb3JpZ2lu${'E2eFakeSessionToken0'.repeat(6)}`
// Sealed text ending in `-`, so a token glued to it still begins at a word boundary (#7150).
export const GLUED_ENVELOPE = `e2e1.1.${'A'.repeat(59)}-`
// A key on a line of its own and one inside an encoded address: with nothing else to find in the
// update, each has to be recognized right after its escape.
export const PRINTED_LINE_KEY = `ghp_${'e2eFakeToken'.repeat(3)}`
export const PRINTED_URL_KEY = `ghp_${'e2eFakeInUrl'.repeat(3)}`
// A key in color, and one with an underscore right after it.
export const PRINTED_COLOR_KEY = `ghp_${'e2eFakeColor'.repeat(3)}`
export const PRINTED_NAMED_KEY = `ghp_${'e2eFakeNamed'.repeat(3)}`
// The shape of the token a runtime syncs skills with, streamed in small pieces.
export const STREAMED_SKILLS_TOKEN = `nuphos-runtime-skills-v1.ZTJlOmZha2U.1700000000000.${'e2eFake'.repeat(7).slice(0, 43)}`
// A key the agent writes itself, in its reply and its thoughts.
export const STREAMED_KEY = `ghp_${'e2eFakeSaid0'.repeat(3)}`
export const PRINTED_PREFIXED_KEY = `sk-or-v1-${'e2e0fa4e'.repeat(8)}`

function printedKey({ send, sessionId }) {
  const toolCallId = randomUUID()
  const update = (fields) =>
    send({ method: 'session/update', params: { sessionId, update: { toolCallId, ...fields } } })
  const printLines = (stdout) =>
    update({
      toolCallId: randomUUID(),
      sessionUpdate: 'tool_call',
      title: 'Bash',
      kind: 'execute',
      status: 'completed',
      rawInput: { command: `echo ${stdout}` },
      rawOutput: { stdout },
    })
  const stdout = [
    '[default]',
    `aws_secret_access_key = ${PRINTED_SECRET}`,
    `aws_session_token = ${PRINTED_SESSION}`,
  ].join('\n')

  update({
    sessionUpdate: 'tool_call',
    title: 'Bash',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: 'cat ~/.aws/credentials' },
  })
  update({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    rawOutput: { stdout },
    content: [{ type: 'content', content: { type: 'text', text: stdout } }],
  })
  // The agent's own Nuphos tools token, glued to sealed text and split inside its fixed beginning.
  const authorization = toolsServer(sessionId)?.headers.find(({ name }) => name === 'Authorization')
  const token = authorization?.value.replace(/^Bearer /, '') ?? ''

  printLines(`key:\n${PRINTED_LINE_KEY}\nkey end`)
  printLines(`color \u001b[32m${PRINTED_COLOR_KEY}\u001b[0m end`)
  printLines(`name ${PRINTED_NAMED_KEY}_old end`)
  printLines(`https://example.com/?next=a%3D${PRINTED_URL_KEY}%26b`)
  printLines(`prefixed key ${PRINTED_PREFIXED_KEY} end`)
  printLines(`token:\n${token}\ntoken end`)
  const chunk = (text) => textChunk({ send, sessionId, text })

  for (const at of [2, 12, 36]) {
    chunk(`\n${GLUED_ENVELOPE}${token.slice(0, at)}`)
    chunk(`${token.slice(at)} glued`)
  }
  for (const size of [4, 20])
    for (const piece of pieces(`\nskills ${STREAMED_SKILLS_TOKEN}, end`, size)) chunk(piece)
  for (const sessionUpdate of ['agent_message_chunk', 'agent_thought_chunk'])
    for (const text of pieces(`\nsaid ${STREAMED_KEY}, end`, 5))
      textChunk({ send, sessionId, text, sessionUpdate })
  liveOutput({ send, sessionId, text: `live ${STREAMED_SKILLS_TOKEN} and ${STREAMED_KEY}, end\n` })
}

// E2E_COMMANDS: the agent lists a slash command once, then changes its turn's state,
// so the run's later snapshots leave the unchanged list out (#3090).
function listCommands({ send, sessionId }) {
  const update = (fields) =>
    send({ method: 'session/update', params: { sessionId, update: fields } })

  update({
    sessionUpdate: 'available_commands_update',
    availableCommands: [{ name: 'e2e-review', description: 'Review the change' }],
  })
  update({
    sessionUpdate: 'tool_call',
    toolCallId: randomUUID(),
    title: 'E2E long step',
    status: 'in_progress',
  })
}

// E2E_LONG: a reply already long when its chat is opened, as a turn that has run a while,
// sent as a model does, in many small chunks.
function longReply({ send, sessionId }) {
  const chunk = (text) => textChunk({ send, sessionId, text })

  chunk('LONG_START ')
  for (let n = 0; n < 30; n++) {
    const words = Array.from({ length: 100 }, (_, word) => `w${String(n * 100 + word)}`)

    chunk(`${words.join(' ')} `)
  }
  chunk('LONG_END')
}

// E2E_TOOLS: a turn as a Bot's long run has, many finished tool calls with their output, each
// after a line of the agent's own (fictional data).
function toolCards({ send, sessionId }) {
  const update = (fields) =>
    send({ method: 'session/update', params: { sessionId, update: fields } })
  const tools = [
    ['Bash', 'execute', (n) => ({ command: `kubectl get pods -n shop-${String(n)} -o wide` })],
    ['Read', 'read', (n) => ({ file_path: `/srv/app/services/orders/handler_${String(n)}.go` })],
    [
      'Edit',
      'edit',
      (n) => ({
        file_path: `/srv/app/web/src/cart_${String(n)}.ts`,
        old_string: 'a',
        new_string: 'b',
      }),
    ],
    ['Grep', 'search', (n) => ({ pattern: `retryBudget${String(n)}`, path: '/srv/app' })],
  ]

  for (let n = 0; n < 40; n++) {
    const [title, kind, input] = tools[n % tools.length]
    const toolCallId = randomUUID()
    const lines = Array.from(
      { length: 20 },
      (_, line) => `row ${String(line)} of step ${String(n)}: ok`,
    )

    update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `Checking step ${String(n)} next.\n\n` },
    })
    update({
      sessionUpdate: 'tool_call',
      toolCallId,
      title,
      kind,
      status: 'in_progress',
      rawInput: input(n),
    })
    update({
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'completed',
      rawOutput: { stdout: lines.join('\n') },
    })
  }
}

export function scriptedPlan({ send, sessionId, text }) {
  if (!text.includes('E2E_PLAN_REFERENCE')) return
  const toolCallId = randomUUID()
  const update = (fields) =>
    send({ method: 'session/update', params: { sessionId, update: fields } })

  update({
    sessionUpdate: 'tool_call',
    toolCallId,
    title: 'plan_create',
    status: 'in_progress',
    rawInput: { title: 'E2E plan reference' },
  })
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: 'completed',
    rawOutput: { planId: '900' },
  })
}
