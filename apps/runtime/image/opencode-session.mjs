// OpenCode can retry a free-tier refusal inside an open prompt without another ACP update.
// Its loopback status endpoint gives the session-specific retry reason without parsing logs.
import { randomBytes } from 'node:crypto'
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { delimiter, dirname, isAbsolute, join } from 'node:path'

// OpenCode allows every tool unless told to ask, and only a tool that asks reaches the
// conversation's approval rules (Full Access answers it without a card). So the shell
// (`bash` in OpenCode 1.x, `shell` in 2.x), file edits, web fetches and the `nuphos-tools` and
// `nuphos-credentials` calls always ask; a path outside the working directory already does.
// OpenCode names an MCP tool `<server>_<tool>`, with any other character in the server's name
// replaced by `_`, so every server the session opens with asks too. The `nuphos-tools` ones the Claude Code session
// runs without asking (its settings.json allowlist) run here too, and so do the computer and
// Vault tools, which the backend asks about itself for a runtime like this one, so that each
// call gets one card. The provider skills the backend names as unselected for this
// conversation (NUPHOS_HIDDEN_SKILLS) are denied, which also leaves them out of OpenCode's
// skill list, as the Claude Code session already does. OpenCode applies the last rule that
// matches, with the permission keys in the order each first appears across its config layers,
// this one read last. These rules set only the top-level map: a wildcard key such as `*` that
// follows them in a config read before (the global or the workspace opencode.json) still
// decides them, and so does an agent's own `permission`. Each skill name is an OpenCode
// pattern, and a numeric one sorts before the other skill rules; provider skill names are
// plain words.
//
// A rule read last would also turn the person's `deny` for a shell, edit, fetch or server tool
// into a question. So those rules are written under `bash**` or `<server>_**`, the same pattern
// under a key no config of theirs uses, and a plugin has `orderAskRules` move them once OpenCode
// has merged its config. Where that plugin does not load, the tools still ask.
const ASK_PLUGIN = new URL('./opencode-ask-plugin.mjs', import.meta.url).href

const BUILT_IN = ['bash', 'shell', 'edit', 'webfetch'].map((tool) => `${tool}**`)

const RULES = {
  ...Object.fromEntries(BUILT_IN.map((key) => [key, 'ask'])),
  'nuphos-tools_*': 'ask',
  'nuphos-credentials_*': 'ask',
  'nuphos-tools_memory_get': 'allow',
  'nuphos-tools_channel_read': 'allow',
  'nuphos-tools_channel_post': 'allow',
  'nuphos-tools_message_react': 'allow',
  'nuphos-tools_local_exec': 'allow',
  'nuphos-tools_local_terminal': 'allow',
  'nuphos-tools_local_upload': 'allow',
  'nuphos-tools_local_download': 'allow',
  'nuphos-tools_local_browser': 'allow',
  'nuphos-tools_vault_get': 'allow',
}

export function openCodePermissions(env, hiddenSkills = '', mcpServers = []) {
  const hidden = String(hiddenSkills).split(',').filter(Boolean)
  let config
  try {
    config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}')
  } catch {
    return {}
  }
  const { ...permission } =
    typeof config.permission === 'string' ? { '*': config.permission } : (config.permission ?? {})
  const servers = mcpServers
    .map((name) => `${name.replace(/[^\w-]/g, '_')}_*`)
    .filter((key) => !(key in RULES))
    .map((key) => [`${key}*`, 'ask'])
  for (const [key, action] of [...servers, ...Object.entries(RULES)]) {
    delete permission[key]
    permission[key] = action
  }
  if (hidden.length) {
    const skill =
      typeof permission.skill === 'string' ? { '*': permission.skill } : { ...permission.skill }
    for (const name of hidden) {
      delete skill[name]
      skill[name] = 'deny'
    }
    permission.skill = skill
  }
  const plugin = [...(config.plugin ?? []), ASK_PLUGIN]
  // OpenCode installs its plugin package before it loads any plugin, the first message waiting.
  // npm's own limits let a registry that does not answer hold it for a quarter of an hour.
  const bound = Object.keys(INSTALL_BOUND).some((name) => env[name]) ? {} : INSTALL_BOUND
  return { ...bound, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, plugin, permission }) }
}

const INSTALL_BOUND = { npm_config_fetch_retries: '0', npm_config_fetch_timeout: '30000' }

// The agent's own `npm` keeps npm's limits: it reads an empty setting as unset.
export const openCodeShellEnv = (env) =>
  Object.fromEntries(
    Object.entries(INSTALL_BOUND)
      .filter(([name, value]) => env[name] === value)
      .map(([name]) => [name, '']),
  )

// A rule with every `allow` turned into `ask`. A `deny` stays.
const asking = (rule) => {
  if (rule === 'deny') return rule
  if (typeof rule === 'string') return 'ask'
  return Object.fromEntries(Object.entries(rule).map(([key, action]) => [key, asking(action)]))
}

// A `*` rule that lets a tool run or ask.
const opensEverything = ([key, rule]) => key === '*' && rule !== 'deny' && rule?.['*'] !== 'deny'

/**
 * Rewrites a merged OpenCode config in place so that the tools ask without loosening what the
 * person already denies. OpenCode applies the last rule that matches, so each `ask` goes just
 * after their last `*` that does not deny, where their rules for the same tools still follow it;
 * their `allow`s for those tools become `ask`. The built-in `explore` agent denies `*` in a rule
 * read before the person's, so it is told again to deny the servers' tools.
 */
export function orderAskRules(config) {
  const entries = Object.entries(config.permission ?? {})
  const marked = (key) => BUILT_IN.includes(key) || key.endsWith('_**')
  // `bash**` stands for the tool `bash`, `team_**` for the tools named `team_…`.
  const names = entries.filter(([key]) => marked(key)).map(([key]) => key.slice(0, -2))
  if (!names.length) return
  const prefixes = names.filter((name) => name.endsWith('_'))
  const served = (key) => prefixes.some((prefix) => key.startsWith(prefix))
  const named = (key) => names.includes(key) || served(key)
  const rules = entries
    .filter(([key]) => !marked(key))
    .map(([key, rule]) => [key, named(key) ? asking(rule) : rule])
  const theirs = rules.filter(([key]) => served(key))
  for (const name of names) {
    const all = name.endsWith('_') ? `${name}*` : name
    const own = rules.findIndex(([key]) => key === all)
    if (own > rules.findLastIndex(opensEverything)) {
      // Rules of theirs that name only some patterns leave the rest to ask.
      const rule = rules[own][1]
      if (typeof rule === 'object') rules[own] = [all, { '*': 'ask', ...rule }]
      continue
    }
    if (own >= 0) rules.splice(own, 1)
    rules.splice(rules.findLastIndex(opensEverything) + 1, 0, [all, 'ask'])
  }
  config.permission = Object.fromEntries(rules)
  if (!prefixes.length || '*' in config.permission) return
  const explore = config.agent?.explore
  const set = Object.entries(explore?.permission ?? {}).map(([key, rule]) => [
    key,
    served(key) ? asking(rule) : rule,
  ])
  const denied = Object.fromEntries([
    ...prefixes.map((prefix) => [`${prefix}*`, 'deny']),
    ...theirs,
  ])
  for (const [key] of set) delete denied[key]
  config.agent = {
    ...config.agent,
    explore: { ...explore, permission: { ...denied, ...Object.fromEntries(set) } },
  }
}

export function openCodeStatusRefusal(status, sessionId) {
  const entry = status?.[sessionId]

  if (entry?.type !== 'retry') return undefined
  if (
    entry.action?.reason !== 'free_tier_limit' &&
    !/^free usage limit reached\b/i.test(entry.message ?? '')
  )
    return undefined
  return typeof entry.message === 'string' && entry.message.trim() ? entry.message : undefined
}

/** Choose a loopback port and a fresh password for one OpenCode process. */
export async function openCodeEndpoint() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return { port, password: randomBytes(24).toString('hex') }
}

const openCodeUrl = (endpoint, path, directory) =>
  `http://127.0.0.1:${endpoint.port}${path}${directory ? `?directory=${encodeURIComponent(directory)}` : ''}`
const openCodeAuthorization = (endpoint) =>
  `Basic ${Buffer.from(`opencode:${endpoint.password}`).toString('base64')}`

/** The session a subagent's session was started from; undefined for any other, or if unread. */
export async function openCodeParent(endpoint, sessionId, directory) {
  try {
    const response = await fetch(
      openCodeUrl(endpoint, `/session/${encodeURIComponent(sessionId)}`, directory),
      {
        headers: { Authorization: openCodeAuthorization(endpoint) },
        signal: AbortSignal.timeout(5000),
      },
    )
    return response.ok ? (await response.json()).parentID : undefined
  } catch {
    return undefined
  }
}

/** The arguments of a tool call in one of the session's latest messages; undefined if unread. */
export async function openCodeToolInput(endpoint, sessionId, callId, directory) {
  try {
    const url = new URL(
      openCodeUrl(endpoint, `/session/${encodeURIComponent(sessionId)}/message`, directory),
    )
    url.searchParams.set('limit', '10')
    const response = await fetch(url, {
      headers: { Authorization: openCodeAuthorization(endpoint) },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return undefined
    const parts = (await response.json()).flatMap((message) => message.parts)
    return parts.findLast((part) => part.callID === callId)?.state.input
  } catch {
    return undefined
  }
}

/** Answers a permission request OpenCode is waiting on: `once`, `always` or `reject`. */
export async function openCodePermissionReply(endpoint, permissionId, reply, directory) {
  const response = await fetch(
    openCodeUrl(endpoint, `/permission/${encodeURIComponent(permissionId)}/reply`, directory),
    {
      method: 'POST',
      headers: {
        Authorization: openCodeAuthorization(endpoint),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reply }),
      signal: AbortSignal.timeout(5000),
    },
  )
  if (!response.ok) throw new Error(`OpenCode answered ${response.status}`)
}

/** An unavailable or malformed endpoint is not a reason to end a turn. */
export async function openCodeRefusal(endpoint, sessionId, directory) {
  try {
    const response = await fetch(openCodeUrl(endpoint, '/session/status', directory), {
      headers: { Authorization: openCodeAuthorization(endpoint) },
      signal: AbortSignal.timeout(1500),
    })
    if (!response.ok) return undefined
    return openCodeStatusRefusal(await response.json(), sessionId)
  } catch {
    return undefined
  }
}

const clip = (text, length = 300) =>
  typeof text === 'string' && text.trim() ? text.trim().slice(0, length) : undefined

/**
 * What one OpenCode bus event says about a session's model requests: a retry it is waiting
 * out (`session.status`), or the error that ended a request (`session.error`). OpenCode does
 * not publish its successful requests or the HTTP status of each attempt, only the status
 * code of an API error.
 */
export function openCodeTurnEvent(event, sessionId) {
  const properties = event?.properties
  if (!properties || properties.sessionID !== sessionId) return undefined
  if (event.type === 'session.status' && properties.status?.type === 'retry')
    return {
      retry: {
        attempt: Number.isInteger(properties.status.attempt) ? properties.status.attempt : 1,
        ...(clip(properties.status.message) ? { message: clip(properties.status.message) } : {}),
      },
    }
  if (event.type === 'session.error' && properties.error) {
    const { name, data } = properties.error
    return {
      error: {
        ...(typeof name === 'string' ? { name } : {}),
        ...(clip(data?.message) ? { message: clip(data.message) } : {}),
        ...(Number.isInteger(data?.statusCode) ? { statusCode: data.statusCode } : {}),
      },
    }
  }
  return undefined
}

/**
 * Follows OpenCode's event stream for a directory until `stop` is called or the stream ends,
 * then calls `onEnd`, also when it could not connect. Whatever cannot be read leaves the turn
 * as it is.
 */
export function openCodeEvents(endpoint, directory, onEvent, onEnd = () => {}) {
  const controller = new AbortController()
  void (async () => {
    const response = await fetch(openCodeUrl(endpoint, '/event', directory), {
      headers: { Accept: 'text/event-stream', Authorization: openCodeAuthorization(endpoint) },
      signal: controller.signal,
    })
    if (!response.ok || !response.body) return
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        try {
          onEvent(JSON.parse(line.slice(5)))
        } catch {
          // Not an event this reads.
        }
      }
    }
  })()
    .catch(() => {})
    .finally(onEnd)
  return () => controller.abort()
}

/** The installed build an executable name resolves to on PATH, or undefined. */
export function openCodeBuild(executable, env) {
  const candidates =
    isAbsolute(executable) || executable.includes('/')
      ? [executable]
      : String(env.PATH ?? '')
          .split(delimiter)
          .filter(Boolean)
          .map((directory) => join(directory, executable))
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK)
      const real = realpathSync(candidate)
      const stat = statSync(real)
      if (stat.isFile()) return `${real}:${String(stat.size)}:${String(stat.mtimeMs)}`
    } catch {
      // Not this one.
    }
  }
  return undefined
}

// OpenCode answers `initialize` from its build and the request alone (acp/service.ts), so a
// shim that answered it once can answer it again without starting OpenCode. A session's own
// process is then the only one started before the first prompt, instead of a runtime-env
// process that the session replaces at once. The answers live in the runtime home, by build
// and by request; another build or request starts OpenCode as before.
export function openCodeInitializeCache(home, build) {
  if (!home || !build) return undefined
  const file = join(home, '.cache', 'nuphos', 'opencode-initialize.json')
  const load = () => {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8'))
      return stored?.build === build && Array.isArray(stored.answers) ? stored.answers : []
    } catch {
      return []
    }
  }
  return {
    /** Whether any answer is kept for this build. */
    has: () => load().length > 0,
    read: (params) => {
      const key = JSON.stringify(params ?? null)
      return load().find((answer) => answer.key === key)?.result
    },
    write: (params, result) => {
      const key = JSON.stringify(params ?? null)
      const answers = [{ key, result }, ...load().filter((answer) => answer.key !== key)].slice(
        0,
        4,
      )
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
        const temporary = `${file}.${String(process.pid)}`
        writeFileSync(temporary, JSON.stringify({ build, answers }), { mode: 0o600 })
        renameSync(temporary, file)
      } catch {
        // Unkept, the next shim starts OpenCode to answer, as before.
      }
    },
  }
}
