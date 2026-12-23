import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { toolsServer } from './fixture-mcp.mjs'

// Each session's model settings, as a real agent reports and changes them. The first
// agent offers a model the second does not, as two versions of one agent can.
const settings = new Map()
const choice = (value) => ({ value, name: value })
const shared = ['fixture', 'fixture-small']
const first = process.env.E2E_AGENT === 'first'
const models = first ? [...shared, 'fixture-large'] : shared
// While its scenario asks (E2E_STAND_IN), the first agent also offers Claude Code's
// "Default", which names the model it stands for and is a new session's model, and
// Claude Code's effort levels, whose "default" names the level it stands for.
const standIn = { value: 'default', name: 'Default (recommended)', description: 'fixture' }
// While a `behind` file beside the log names a model, a session with Nuphos's tools offers it
// and stays on it whatever it was asked to start on; a model probe, opened without them, never
// lists it: the session runs a model its computer's list lacks.
const behind = join(dirname(process.env.E2E_ACP_LOG ?? ''), 'behind')
const unlistedFor = (sessionId) =>
  toolsServer(sessionId) && existsSync(behind) && readFileSync(behind, 'utf8')
const meta = 'ai.nuphos/runtimeDefaults'

/** A new session's params, with no model to start on when it stays on the unlisted one. */
export function heldDefaults(sessionId, params) {
  if (!unlistedFor(sessionId)) return params
  const { model: _model, ...defaults } = params._meta?.[meta] ?? {}

  return { ...params, _meta: { ...params._meta, [meta]: defaults } }
}

const effort = {
  id: 'effort',
  name: 'Effort',
  category: 'thought_level',
  type: 'select',
  currentValue: 'default',
  options: [
    { value: 'default', name: 'Default', description: 'low' },
    choice('low'),
    choice('high'),
  ],
}
// The Codex agent's reasoning effort, which starts on Low as Codex can.
const codexEffort = {
  id: 'reasoning_effort',
  name: 'Reasoning effort',
  category: 'thought_level',
  type: 'select',
  currentValue: 'low',
  options: [choice('low'), choice('medium'), choice('high')],
}
const codex = process.env.E2E_AGENT === 'codex'
const newSettings = (sessionId) => {
  const claudeLike = first && existsSync(process.env.E2E_STAND_IN ?? '')
  const unlisted = unlistedFor(sessionId)
  const listed = unlisted ? [...models, unlisted] : models

  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: claudeLike ? 'default' : unlisted || 'fixture',
      options: [...(claudeLike ? [standIn] : []), ...listed.map(choice)],
    },
    {
      id: 'fast',
      name: 'Fast',
      type: 'select',
      currentValue: 'off',
      options: [choice('off'), choice('on')],
    },
    ...(claudeLike ? [effort] : []),
    ...(codex ? [{ ...codexEffort, options: [...codexEffort.options] }] : []),
  ]
}

/** The model a session runs on now, which is the model its next turn receives. */
export const currentModel = (sessionId) =>
  settings.get(sessionId)?.find((option) => option.id === 'model')?.currentValue

/** Reports the model a `behind` file named after the session opened, once the session moves to
 *  it by itself, as an agent switching models mid-turn does (#5407). */
export function reportDrift(send, sessionId) {
  const configOptions = settings.get(sessionId)
  const model = configOptions?.find((option) => option.id === 'model')
  const unlisted = unlistedFor(sessionId)

  if (!model || !unlisted || model.currentValue === unlisted) return
  if (!model.options.some((candidate) => candidate.value === unlisted))
    model.options.push(choice(unlisted))
  model.currentValue = unlisted
  send({
    method: 'session/update',
    params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions } },
  })
}

// While a `refuse-settings` file sits beside the log, the agent turns every settings change down,
// as a provider that no longer serves a model does. OpenAB reports that as the agent's refusal.
const refusing = join(dirname(process.env.E2E_ACP_LOG ?? ''), 'refuse-settings')

/** The answer to `session/set_config_option`, or the agent's refusal while the scenario asks for one. */
export function setSetting({ sessionId, configId, value }, log) {
  if (existsSync(refusing)) {
    log({ sessionId, event: 'setting-refused', detail: `${configId}=${value}` })
    throw Object.assign(new Error('The provider does not serve this model'), { code: -32603 })
  }

  return { configOptions: applySetting(sessionId, configId, value, log) }
}

/** A session's settings, after setting `id` to `value` when that is on offer; `log` records the request. */
export function applySetting(sessionId, id, value, log) {
  log?.({ sessionId, event: 'setting', detail: `${id}=${value}` })
  const list = settings.get(sessionId) ?? newSettings(sessionId)
  const option = list.find((candidate) => candidate.id === id)

  if (option?.options.some((candidate) => candidate.value === value)) option.currentValue = value
  settings.set(sessionId, list)

  return list
}

/** The response language a turn's prompt names (#3469). */
export function promptLanguage(text) {
  return /Response language: ([^.\n]+)\./.exec(text)?.[1]
}

/** What a turn's prompt says: its language, and the conversation a fresh session carries (#3970). */
export function turnFacts(text) {
  const history = text.includes('continues from earlier turns')
    ? {
        chars: text.length,
        omitted: text.includes('Earlier turns are omitted'),
        readConversation: text.includes('read_conversation'),
      }
    : undefined

  // The Pending block a turn carries while its Task has open Inbox questions or notes:
  // the header line, then one line per listed note.
  return {
    language: promptLanguage(text),
    history,
    pending: /^Pending: .*(?:\n(?:- |… ).*)*/m.exec(text)?.[0],
    // Nuphos tells the agent when a person answers its question.
    answered: /^Your question \(requestId \S+\) was answered\./m.test(text) || undefined,
  }
}

/** The Claude Code settings a session was opened with that only a Bot's carry (#3970). */
export const botEnv = (params) =>
  Object.fromEntries(
    Object.entries(params._meta?.claudeCode?.options?.env ?? {}).filter(([key]) =>
      ['CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION'].includes(key),
    ),
  )

/** E2E_LONG_REPLY: about 12k characters, so a few turns outgrow a fresh session's history. */
export const longReply = (text) =>
  text.includes('E2E_LONG_REPLY') ? ` ${'filler '.repeat(1_700)}` : ''
