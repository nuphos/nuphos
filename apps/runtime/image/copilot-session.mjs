// GitHub Copilot CLI behind acp-shim.mjs. `copilot --acp --stdio` asks the client with
// `session/request_permission` before it edits a file or runs a command (checked against
// 1.0.129 with test/copilot-acp-permission-smoke.mjs), so Nuphos's approvals and Full Access
// apply to it as to the other agents. Copilot also has its own ways to approve everything
// without asking, and none of them goes through the client: its Autopilot mode, its
// `allow_all` session option, the `/allow-all` and `/yolo` commands, and COPILOT_ALLOW_ALL
// in its environment. A Nuphos conversation turns those off, so every write and command
// still reaches the conversation's approval (or its Full Access) instead.

/** Copilot's slash commands that approve tools, or change approvals, without the client. */
export const COPILOT_BLOCKED_COMMANDS = new Set([
  'allow-all',
  'yolo',
  'autopilot',
  'permissions',
  'escalate',
])

const REFUSAL =
  'is turned off in Nuphos: file edits and commands are approved in the conversation, or by its Full Access.'

const isAutopilot = (value) =>
  typeof value === 'string' && /(?:^|[#/])autopilot$/iu.test(value.trim())

/** The slash command a prompt starts with, lowercased, if any. */
function slashCommand(prompt) {
  const first = Array.isArray(prompt) ? prompt.find((block) => block?.type === 'text') : undefined
  const match = /^\s*\/([A-Za-z][\w-]*)(?:\s|$)/u.exec(first?.text ?? '')
  return match?.[1].toLowerCase()
}

/**
 * The frames that answer a client message Copilot must not see, or undefined to pass it on:
 * switching to Autopilot, turning on `allow_all`, or a prompt that is one of the blocked commands.
 */
export function copilotRefusal(message) {
  const params = message?.params ?? {}
  const reply = (text) => ({
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32602, message: `${text} ${REFUSAL}` },
  })
  if (message?.method === 'session/set_mode' && isAutopilot(params.modeId))
    return [reply('Copilot Autopilot')]
  if (message?.method === 'session/set_config_option') {
    if (params.configId === 'allow_all') return [reply('Copilot allow-all')]
    if (params.configId === 'mode' && isAutopilot(params.value)) return [reply('Copilot Autopilot')]
  }
  if (message?.method !== 'session/prompt') return undefined
  const command = slashCommand(params.prompt)
  if (!command || !COPILOT_BLOCKED_COMMANDS.has(command)) return undefined
  return [
    {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `\`/${command}\` ${REFUSAL}` },
        },
      },
    },
    { jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } },
  ]
}

const hasMeta = (entry) => Boolean(entry?._meta) && typeof entry._meta === 'object'

/**
 * One entry per id, in the order Copilot gives them. Copilot can list a model twice under one
 * id (1.0.129 lists `auto` twice for a free plan, once with its usage in `_meta`); the entry
 * with `_meta` is kept, or the first when neither has one.
 */
export function uniqueModels(entries, idOf) {
  const kept = new Map()
  for (const entry of entries) {
    const id = idOf(entry)
    if (!kept.has(id) || (!hasMeta(kept.get(id)) && hasMeta(entry))) kept.set(id, entry)
  }
  return entries.filter((entry) => kept.get(idOf(entry)) === entry)
}

/**
 * Drops what copilotRefusal refuses from the modes, options and commands Copilot offers, and
 * any model it lists twice.
 */
export function copilotOffers(message) {
  for (const holder of [message?.result, message?.params?.update]) {
    if (!holder || typeof holder !== 'object') continue
    const modes = holder.modes ?? holder
    if (Array.isArray(modes.availableModes))
      modes.availableModes = modes.availableModes.filter((mode) => !isAutopilot(mode?.id))
    if (Array.isArray(holder.models?.availableModels))
      holder.models.availableModels = uniqueModels(
        holder.models.availableModels,
        (model) => model?.modelId,
      )
    if (Array.isArray(holder.configOptions)) {
      holder.configOptions = holder.configOptions.filter((option) => option?.id !== 'allow_all')
      for (const option of holder.configOptions) {
        if (option?.id === 'mode' && Array.isArray(option.options))
          option.options = option.options.filter((choice) => !isAutopilot(choice?.value))
        if (option?.id === 'model' && Array.isArray(option.options))
          option.options = uniqueModels(option.options, (choice) => choice?.value)
      }
    }
    if (Array.isArray(holder.availableCommands))
      holder.availableCommands = holder.availableCommands.filter(
        (command) => !COPILOT_BLOCKED_COMMANDS.has(String(command?.name).replace(/^\//u, '')),
      )
  }
  return message
}

// Copilot titles an MCP call `<server>-<tool>` when it announces it, and asks about it by the
// bare `<tool>`. Nuphos reads MCP calls as Claude Code names them, `mcp__<server>__<tool>`: that
// is how it tells a Bot's reply (channel_post) from any other tool, above all in an automatic
// turn, where nobody is there to approve it. The shim renames both.

/** What a call that is no known server's is named. */
const UNKNOWN_TOOL = 'copilot'
/** For each MCP call Copilot announced and has not finished, by session and call id: the Claude
 *  Code name it has for each bare tool name its title can be read as. */
const mcpCalls = new Map()
const MAX_MCP_CALLS = 500
/** Announcements held for the request that names the call, when its title has two readings. One
 *  passed on before that stays here, to be corrected if Copilot still asks. */
const heldCalls = new Map()
/** How long one is held: Copilot asks right after it announces a call, if it asks at all. */
const HOLD_MS = 1000

/** One call's map key, its session's own: two sessions can reuse one tool call id. */
const mcpCallKey = (session, toolCallId) => `${session?.id ?? ''}\u0000${toolCallId}`

/** The announcement held for a call, now to be passed on. */
function takeHeld(key) {
  const held = heldCalls.get(key)
  if (!held || held.passed) return []
  clearTimeout(held.timer)
  held.passed = true
  return [held.message]
}

/** What to pass on for a held call once the request named it: its announcement under that name, or
 *  an update that gives the name when the announcement is already passed on. */
function namedCall(key, title) {
  const held = heldCalls.get(key)
  if (!held) return []
  const { message, passed } = held
  clearTimeout(held.timer)
  heldCalls.delete(key)
  // The call may be running by now, and with newer arguments than it was announced with.
  const update = passed
    ? { sessionUpdate: 'tool_call_update', toolCallId: message.params?.update?.toolCallId, title }
    : { ...message.params.update, title }
  return [{ ...message, params: { ...message.params, update } }]
}

/** The announcements still held, for when the turn or Copilot itself ends: one session's when
 *  asked with it, or every session's when Copilot itself ends and nothing is asked again. */
export function copilotHeldCalls(session) {
  if (session === undefined) {
    const messages = [...heldCalls.keys()].flatMap(takeHeld)
    heldCalls.clear()
    return messages
  }
  // A prefix of its own, so one session's end cannot release another session's calls.
  const prefix = `${session?.id ?? ''}\u0000`
  const keys = [...heldCalls.keys()].filter((key) => key.startsWith(prefix))
  const messages = keys.flatMap(takeHeld)
  for (const key of keys) heldCalls.delete(key)
  return messages
}

// `mcp__<server>__<tool>` for Copilot's `<server>-<tool>` title, by `<tool>`, for each server
// the session's alias map carries: `a-b-c` is `c` of `a-b`, or `b-c` of `a`.
export function copilotMcpTitles(title, aliases) {
  const names = new Map()
  if (typeof title !== 'string') return names
  for (const [server, name] of aliases ?? []) {
    const tool = title.slice(server.length + 1)
    if (!tool || !title.startsWith(`${server}-`)) continue
    // Only Nuphos's own server can start a title with the suffix in it.
    if (server !== name) return new Map([[tool, `mcp__${name}__${tool}`]])
    names.set(tool, `mcp__${name}__${tool}`)
  }
  return names
}

/** Gives a call of no known server a plain name, which counts before its title. */
function nameUnknown(call) {
  if (typeof call?.title === 'string') call.name = UNKNOWN_TOOL
}

/**
 * Renames Copilot's MCP calls, in its tool updates and permission requests, as Claude Code names
 * them. Returns the messages to pass on now: a call its title does not settle is announced once
 * Copilot asks about it, so the transcript and the approval give it one name. One Copilot does not
 * ask about is announced under Copilot's own title: by `later` after a moment, or before its next
 * update or the end of the turn if that comes first. If Copilot asks after that, an update gives
 * the call its name. `session` carries the frame's session id and that session's alias map, so a
 * permission request answers by its own session's names, and the end of one prompt releases only
 * its session's held calls.
 */
export function copilotMcpNames(message, later, session) {
  const announceLater = typeof later === 'function' ? later : undefined
  const aliases = session?.aliases ?? new Map()
  // The answer to a prompt, whether the turn finished, was cancelled or failed.
  if (message?.method === undefined && (message?.result?.stopReason || message?.error))
    return [...copilotHeldCalls(session), message]
  if (message?.method === 'session/update') {
    const update = message.params?.update
    if (update?.sessionUpdate !== 'tool_call' && update?.sessionUpdate !== 'tool_call_update')
      return [message]
    const id = update.toolCallId
    const key = mcpCallKey(session, id)
    const known = mcpCalls.get(key)
    // With a `description` argument, the announced title is that text, not `<server>-<tool>`.
    const names = update.rawInput?.description ? new Map() : copilotMcpTitles(update.title, aliases)
    if (known?.size === 1 && names.size > 1) {
      // The request already told which tool this is.
      ;[update.title] = known.values()
    } else if (names.size) {
      if (names.size === 1) [update.title] = names.values()
      if (typeof id === 'string') {
        if (mcpCalls.size >= MAX_MCP_CALLS) {
          const [oldest] = mcpCalls.keys()
          mcpCalls.delete(oldest)
          if (heldCalls.get(oldest)?.passed) heldCalls.delete(oldest)
        }
        mcpCalls.set(key, names)
        if (names.size > 1 && update.sessionUpdate === 'tool_call' && update.status === 'pending') {
          const timer = setTimeout(() => takeHeld(key).forEach(announceLater), HOLD_MS)
          heldCalls.set(key, { message, timer })
          return []
        }
      }
    } else nameUnknown(update)
    const messages = [...takeHeld(key), message]
    if (update.status === 'completed' || update.status === 'failed') {
      mcpCalls.delete(key)
      heldCalls.delete(key)
    }
    return messages
  } else if (message?.method === 'session/request_permission') {
    const toolCall = message.params?.toolCall
    const key = mcpCallKey(session, toolCall?.toolCallId)
    const names = mcpCalls.get(key)
    const name =
      toolCall?.title === undefined && names?.size === 1
        ? names.values().next().value
        : names?.get(toolCall.title)
    if (name) {
      // The bare tool name matched what this call was announced as, so Nuphos can go by it. A
      // command is titled with its own text both times, and is not renamed here.
      if (names.size > 1) mcpCalls.set(key, new Map([[toolCall.title, name]]))
      Object.assign(toolCall, { title: name, name })
      return [...namedCall(key, name), message]
    } else nameUnknown(toolCall)
    return [...takeHeld(key), message]
  }
  return [message]
}
