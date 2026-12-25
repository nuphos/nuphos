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

/** The MCP servers the client gave Copilot's sessions, by name. */
const mcpServerNames = new Set()
/** The Claude Code name of each MCP call Copilot announced and has not finished, by its id. */
const mcpCalls = new Map()
const MAX_MCP_CALLS = 500

/** Notes the MCP servers a client message gives Copilot, to tell them in its tool titles. */
export function copilotMcpServers(message) {
  if (!/^session\/(?:new|load|resume)$/u.test(message?.method ?? '')) return
  for (const server of message.params?.mcpServers ?? [])
    if (typeof server?.name === 'string' && server.name) mcpServerNames.add(server.name)
}

/** `mcp__<server>__<tool>` for Copilot's `<server>-<tool>` title of a known server, else undefined. */
export function copilotMcpTitle(title, servers = mcpServerNames) {
  if (typeof title !== 'string') return undefined
  let found
  for (const server of servers)
    if (
      title.length > server.length + 1 &&
      title.startsWith(`${server}-`) &&
      (!found || server.length > found.length)
    )
      found = server
  return found && `mcp__${found}__${title.slice(found.length + 1)}`
}

/** Renames Copilot's MCP calls, in its tool updates and permission requests, as Claude Code names them. */
export function copilotMcpNames(message) {
  if (message?.method === 'session/update') {
    const update = message.params?.update
    if (update?.sessionUpdate !== 'tool_call' && update?.sessionUpdate !== 'tool_call_update')
      return message
    const id = update.toolCallId
    const name = copilotMcpTitle(update.title)
    if (name) {
      update.title = name
      if (typeof id === 'string') {
        if (mcpCalls.size >= MAX_MCP_CALLS) mcpCalls.delete(mcpCalls.keys().next().value)
        mcpCalls.set(id, name)
      }
    }
    if (update.status === 'completed' || update.status === 'failed') mcpCalls.delete(id)
  } else if (message?.method === 'session/request_permission') {
    const toolCall = message.params?.toolCall
    const name = mcpCalls.get(toolCall?.toolCallId)
    if (name && (toolCall.title === undefined || name.endsWith(`__${toolCall.title}`)))
      // The bare tool name matched what this call was announced as, so Nuphos can go by it. A
      // command is titled with its own text both times, and is not renamed here.
      Object.assign(toolCall, { title: name, name })
  }
  return message
}
