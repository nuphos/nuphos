// Deterministic model substitute, behind the real OpenAB executable and ACP transport.
// No network tools, GitHub credentials, or real inference are used.
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

import { nuphosApplyRuntimeDefaults } from '../../apps/runtime/image/runtime-defaults.mjs'
import { nuphosSessionHomeEnv } from '../../apps/runtime/image/session-home.mjs'

import { formSteps } from './acp-fixture-form.mjs'
import { askSteps, credentialsSelected } from './fixture-ask.mjs'
import { answerChannel } from './fixture-channel.mjs'
import { scriptedPlan, scriptedUpdates } from './fixture-commands.mjs'
import { fileLink } from './fixture-file-link.mjs'
import { answerPermission, askPermission, titledCall } from './fixture-permission.mjs'
import { hop, inherit, startThread } from './fixture-hop.mjs'
import {
  call,
  callNamed,
  instruction,
  confirmWork,
  personalToken,
  recheck,
  reportBack,
  reporting,
  setToolsServer,
  subtask,
} from './fixture-mcp.mjs'
import {
  applySetting,
  currentModel,
  heldDefaults,
  longReply,
  reportDrift,
  turnFacts,
} from './fixture-settings.mjs'
import { discoveryFails, initialize, opening, updatedRule } from './fixture-session.mjs'
import { reportWorking, steer } from './fixture-steering.mjs'
import { retune } from './fixture-retune.mjs'
import { refuse } from './fixture-turn-refusals.mjs'
import { CLAUDE_TURN_QUOTA, CLAUDE_TURN_USAGE } from './fixture-usage.mjs'
import { visualize } from './fixture-visualize.mjs'

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
// Every entry names the agent host it ran on, which is what tells two runtimes apart.
const log = (entry) =>
  appendFileSync(
    process.env.E2E_ACP_LOG,
    `${JSON.stringify({ agent: process.env.E2E_AGENT, ...entry })}\n`,
  )

// A prompt containing E2E_HOLD stays in its turn until the client cancels it.
const held = new Map()
// The environment each session opened with, which names its conversation and so its home.
const sessionEnvs = new Map()
// The thread E2E_THREAD started last, for E2E_POKE to message.
let thread

const refused = (message) => Boolean(message.error ?? message.result?.isError)
const step = reporting(send)

const form = formSteps({ call: step, log, refused })
const ask = askSteps({ call: step, log, refused })

// A delegated turn names its sender by title, which carries the sender's own
// markers, so the fixture tells such a turn by its prompt and does not delegate again.
const CHILD = 'Child task'

/** Starts a sub-agent on an agent other than this one, in fast mode when asked. */
async function delegate(sessionId, fast) {
  const listed = await call(sessionId, 'list_agent_runtimes', { label: 'List the agents' })
  const other = listed.result?.structuredContent?.runtimes?.find((runtime) => !runtime.current)
  const start = (prompt, speed) =>
    call(sessionId, 'create_thread', {
      label: 'Delegate to another agent',
      title: 'E2E child',
      prompt,
      runtimeId: other?.runtimeId,
      ...(speed ? { fast: speed } : {}),
    })
  const detail = (message) => message.error?.message ?? message.result?.content?.[0]?.text
  const message = await start(
    `${CHILD} E2E_DELIVERY:${fast ? 'child-fast' : 'child'}`,
    fast && 'on',
  )

  log({ sessionId, event: 'delegated', isError: refused(message), detail: detail(message) })
  // A speed the agent does not offer is refused, and the refusal names the ones it does.
  if (fast) log({ sessionId, event: 'refused', detail: detail(await start(CHILD, 'warp')) })
}

const permission = (...args) => askPermission({ send, log }, ...args)

// Sessions whose answer the first agent refuses as out of usage (#3055).
const late = new Set()

async function prompt({ sessionId, prompt: parts, _meta }) {
  const text = parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
  const markers = text.match(/E2E_DELIVERY:[a-z0-9-]+/g) ?? []
  const marker = markers.at(-1) ?? 'E2E_DELIVERY:missing'

  log({
    sessionId,
    marker,
    markers,
    event: 'start',
    update: updatedRule(parts, _meta),
    ...turnFacts(text),
    model: currentModel(sessionId),
  })
  // #3051, #3055: the first agent refuses this prompt, or an E2E_ASK_LATE answer, as out of usage.
  if (text.includes('E2E_ASK_LATE')) late.add(sessionId)
  const outOfUsage =
    text.includes('E2E_USAGE_LIMIT') || (late.has(sessionId) && !text.includes('E2E_ASK'))

  refuse(text, outOfUsage && process.env.E2E_AGENT !== 'second', { send, sessionId })
  // Nuphos tells the agent when a person dismisses its question.
  if (text.includes('was dismissed by')) log({ sessionId, marker, event: 'dismissed' })
  if (text.includes('E2E_DELEGATE') && !text.includes(CHILD)) {
    await delegate(sessionId, text.includes('E2E_DELEGATE_FAST'))
  }
  await form(sessionId, text)
  // A thread started here, then moved (E2E_HOP), or left on this session's model (E2E_INHERIT).
  if (/E2E_(HOP|INHERIT)/.test(text) && !text.includes(CHILD))
    await (text.includes('E2E_HOP') ? hop : inherit)({ call, send, log, sessionId, child: CHILD })
  if (text.includes('E2E_RETUNE') && !text.includes(CHILD))
    await retune({ call, step, log, sessionId, child: CHILD })
  if (text.includes('E2E_SUBTASK')) await subtask({ log, sessionId, marker })
  // The turn that says a question's credentials are selected continues; it never asks again.
  if (!credentialsSelected(log, sessionId, text) && text.includes('E2E_ASK'))
    await ask(sessionId, text)
  // A Bot is woken by its chat's posts and answers there, as only channel_post can.
  const channelId = /\(channelId ([^)]+)\)/.exec(text)?.[1]

  if (channelId) {
    const ask = (toolCall) => permission(sessionId, marker, toolCall)

    await answerChannel({ call, log, sessionId, channelId, text, ask })
  }
  if (process.env.E2E_BOT_ONBOARDING && text.includes('The person just created you'))
    await ask(sessionId, 'preference')
  if (text.includes('E2E_ONBOARDING_COMPLETE')) {
    const result = await call(sessionId, 'update_self', {
      label: 'Save confirmed responsibilities',
      instructions:
        'Review release notes for the project and prepare a weekly summary. Ask before publishing.',
      onboardingComplete: true,
    })

    log({
      sessionId,
      event: 'onboarding-complete',
      isError: refused(result),
      detail: JSON.stringify(result.result),
    })
  }
  // The thread's own prompt can carry its parent's words; only the parent starts one.
  if (text.includes('E2E_THREAD') && !text.includes('E2E_PERMISSION'))
    thread = await startThread({ call, log, sessionId, marker })
  if (text.includes('E2E_POKE')) {
    await call(sessionId, 'send_message_to_thread', {
      label: 'Message the thread',
      threadId: thread,
      prompt: 'Run it again E2E_PERMISSION E2E_DELIVERY:thread-again',
    })
  }
  if (text.includes('E2E_PERMISSION'))
    await permission(sessionId, marker, text.includes('_TITLED') ? titledCall : undefined)
  scriptedUpdates({ send, sessionId, text })
  fileLink({ send, sessionId, text })
  visualize({ send, sessionId, text })
  scriptedPlan({ send, sessionId, text })
  if (text.includes('E2E_CALL')) await callNamed({ log, send, sessionId, text })
  if (text.includes('E2E_ACK_WORK')) await confirmWork({ log, sessionId, marker, text })
  if (text.includes('E2E_PERSONAL_TOKEN')) await personalToken({ log, sessionId, marker, text })
  if (text.includes('E2E_REPORT_BACK')) await reportBack({ log, sessionId, marker })
  if (text.includes('E2E_INSTRUCTION')) await instruction({ log, sessionId, marker })
  // Answers only once the scenario writes E2E_RELEASE (else `release` beside the ACP log, in
  // the artifacts), so a turn can span what it does meanwhile. Meanwhile the session moves to
  // a model a `behind` file names, and reports that, as a runtime does.
  if (text.includes('E2E_WAIT_RELEASE')) {
    const release = process.env.E2E_RELEASE ?? join(dirname(process.env.E2E_ACP_LOG), 'release')

    while (!existsSync(release)) {
      reportDrift(send, sessionId)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  // After the wait, so the write lands in whatever the turn has become meanwhile.
  if (text.includes('E2E_LATE_INSTRUCTION'))
    await instruction({ log, send, sessionId, marker, late: true })
  if (text.includes('E2E_RECHECK')) await recheck({ log, sessionId })
  // A turn that ignores session/cancel, with a tool in its process group and a daemonized
  // process out of it, both in the session's home as Claude Code's tools are. Their pids and
  // that home go beside the ACP log.
  if (text.includes('E2E_STUBBORN')) {
    const label = /E2E_DELIVERY:([a-z0-9-]+)/.exec(text)?.[1] ?? 'stubborn'
    const home = nuphosSessionHomeEnv(sessionEnvs.get(sessionId) ?? {}).HOME
    const idle = ['-e', 'setTimeout(() => {}, 600_000)']
    const env = { ...process.env, HOME: home }
    const tool = spawn(process.execPath, idle, { env, stdio: 'ignore' })
    const daemon = spawn(process.execPath, idle, { env, detached: true, stdio: 'ignore' })

    daemon.unref()
    writeFileSync(
      join(dirname(process.env.E2E_ACP_LOG), `${label}.pids.json`),
      JSON.stringify({ agent: process.pid, tool: tool.pid, daemon: daemon.pid, home }),
    )
    reportWorking(send, sessionId)
    await new Promise(() => {})
  }
  if (text.includes('E2E_HOLD')) {
    reportWorking(send, sessionId)
    await new Promise((resolve) => held.set(sessionId, resolve))
    log({ sessionId, marker, event: 'cancelled' })

    return { stopReason: 'cancelled' }
  }
  await new Promise((resolve) => setTimeout(resolve, 1000))
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `ACK ${marker}${longReply(text)}` },
      },
    },
  })
  log({ sessionId, marker, event: 'finish' })

  return text.includes('E2E_TURN_USAGE')
    ? { stopReason: 'end_turn', usage: CLAUDE_TURN_USAGE, _meta: { quota: CLAUDE_TURN_QUOTA } }
    : { stopReason: 'end_turn' }
}

async function answer(request) {
  switch (request.method) {
    case 'initialize':
      return initialize(request.params)
    case 'session/new': {
      const sessionId = randomUUID()

      if (discoveryFails(log)) throw new Error('The fixture cannot list its models yet')
      log({ event: 'opening' })
      // A slow agent start: the session does not open while this file exists.
      while (existsSync(process.env.E2E_HOLD_OPENING)) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }

      setToolsServer(
        sessionId,
        request.params.mcpServers?.find(({ name }) => name === 'nuphos-tools'),
      )

      // The settings the conversation was created with, applied by the runtime's own code,
      // which leaves a value this agent does not offer to the agent's own choice.
      const defaults = request.params._meta?.['ai.nuphos/runtimeDefaults'] ?? {}
      const agent = {
        setSessionConfigOption: async ({ configId, value }) => ({
          configOptions: applySetting(sessionId, configId, value),
        }),
      }

      sessionEnvs.set(sessionId, request.params._meta?.claudeCode?.options?.env)
      log({ sessionId, event: 'session', defaults, ...opening(request.params) })

      return nuphosApplyRuntimeDefaults(agent, heldDefaults(sessionId, request.params), {
        sessionId,
        configOptions: applySetting(sessionId),
      })
    }
    case 'session/prompt':
      return prompt(request.params)
    case 'session/load':
      // A restarted host loads the session with its tools again, as it opened it.
      setToolsServer(
        request.params.sessionId,
        request.params.mcpServers?.find(({ name }) => name === 'nuphos-tools'),
      )
      log({ sessionId: request.params.sessionId, event: 'loaded', ...opening(request.params) })

      return {}
    case '_session/steering':
      return steer(log, request.params)
    case 'session/set_mode':
      return {}
    case 'session/set_config_option': {
      const { sessionId, configId, value } = request.params

      return { configOptions: applySetting(sessionId, configId, value, log) }
    }
    default:
      throw new Error(`Unsupported fixture method: ${request.method}`)
  }
}

// Requests are answered as they finish, not in order: a held prompt must not
// keep the cancel that ends it from being read.
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line)

  // An answer to a request of this agent's own.
  if (request.method === undefined) {
    answerPermission(request.id, request.result)
    continue
  }
  if (request.method === 'session/cancel') {
    held.get(request.params.sessionId)?.()
    held.delete(request.params.sessionId)
  }
  if (request.id === undefined) continue
  answer(request).then(
    (result) => send({ id: request.id, result }),
    (error) =>
      send({ id: request.id, error: { code: error.code ?? -32601, message: error.message } }),
  )
}
