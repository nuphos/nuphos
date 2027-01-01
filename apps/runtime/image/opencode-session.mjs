// OpenCode can retry a free-tier refusal inside an open prompt without another ACP update.
// Its loopback status endpoint gives the session-specific retry reason without parsing logs.
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { cmdShell } from './cmd-shell.mjs'

// OpenCode allows every tool unless told to ask, and only a tool that asks reaches the
// conversation's approval rules (Full Access answers it without a card). So the shell
// (`bash` in OpenCode 1.x, `shell` in 2.x), file edits, web fetches and the `nuphos-tools` and
// `nuphos-credentials` calls always ask; a path outside the working directory already does.
// OpenCode names an MCP tool `<server>_<tool>`, with any other character in the server's name
// replaced by `_`, so every server the session opens with asks too,
// once the person's config is read (below). The `nuphos-tools` ones the Claude Code session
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
// A rule read last would also turn the person's `deny` for one of a server's tools into a
// question. So before it starts, OpenCode is asked for its merged config (`openCodeConfig`), and
// the rules that can still decide a server's tool are written again after the server's `ask`,
// each as `<key> *`: the same pattern under a key no config of theirs uses. What the person says
// of the shell, edits and web fetches is written again the same way, `allow` as `ask`. The
// built-in `explore` and `plan` agents deny some tools in rules read before the person's, so
// they are told those denials again. Where the config cannot be read, the shell, edits, web
// fetches and Nuphos tools still ask, and no rules are added for the servers, so the person's
// own rules decide. 2.x never shows its config that way, so there a plugin adds the servers'
// asks ahead of the person's rules, and writes what they say of the shell, edits and web fetches
// again after the content's `ask`, so their `deny` stays.

// A directory beside this module: 2.x loads no plugin given as a file.
const MCP_ASK_PLUGIN = new URL('opencode-mcp-ask', import.meta.url).href

// The resource of an ask that plugin is to find. It matches as `*` does, and nobody writes it.
const PLUGIN_ASK = '*'.repeat(9)

const RULES = {
  bash: 'ask',
  shell: 'ask',
  edit: 'ask',
  webfetch: 'ask',
  'nuphos-tools_*': 'ask',
  'nuphos-credentials_*': 'ask',
  'nuphos-desktop_*': 'ask',
  'nuphos-tools_memory_get': 'allow',
  'nuphos-tools_channel_read': 'allow',
  'nuphos-tools_channel_post': 'allow',
  'nuphos-tools_channel_set_instructions': 'allow',
  'nuphos-tools_message_react': 'allow',
  'nuphos-tools_local_exec': 'allow',
  'nuphos-tools_local_terminal': 'allow',
  'nuphos-tools_local_upload': 'allow',
  'nuphos-tools_local_download': 'allow',
  'nuphos-tools_local_browser': 'allow',
  'nuphos-tools_vault_get': 'allow',
}

// Where 2.x finds the session's MCP servers to start them together (opencode-mcp-ask).
const SERVERS_FILE = `nuphos-mcp-${randomUUID()}.json`

/**
 * Leaves an opening session's MCP servers where that plugin reads them, exactly as OpenCode 2.x
 * writes the ones ACP gives it: one that differs is connected again. Only the owner can read the
 * file. The plugin removes it once read; the returned function, which also runs when this process
 * exits, removes one that was not. Without the file, ACP connects the servers one at a time.
 */
export function offerOpenCodeServers(env, servers) {
  if (!servers.length || !env?.OPENCODE_CONFIG_CONTENT?.includes(SERVERS_FILE)) return undefined
  const pairs = (list = []) => Object.fromEntries(list.map(({ name, value }) => [name, value]))
  const file = join(tmpdir(), SERVERS_FILE)
  const written = servers.map(({ name, url, headers, command, args = [], env: environment }) => [
    name,
    url
      ? { type: 'remote', url, headers: pairs(headers), oauth: false }
      : { type: 'local', command: [command, ...args], environment: pairs(environment) },
  ])
  try {
    writeFileSync(file, JSON.stringify(Object.fromEntries(written)), { mode: 0o600, flag: 'wx' })
  } catch {
    return undefined
  }
  const withdraw = () => {
    process.off('exit', withdraw)
    rmSync(file, { force: true })
  }
  process.once('exit', withdraw)
  return withdraw
}

/**
 * The config Nuphos adds to OpenCode's. `theirs` is what OpenCode reads without it, from
 * `openCodeConfig`. Without it the tools of the session's MCP servers get no rule.
 */
export function openCodePermissions(env, hiddenSkills = '', mcpServers = [], theirs) {
  const hidden = String(hiddenSkills).split(',').filter(Boolean)
  let config
  try {
    config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}')
  } catch {
    return {}
  }
  const { ...permission } =
    typeof config.permission === 'string' ? { '*': config.permission } : (config.permission ?? {})
  const external = mcpServers
    .map((name) => `${name.replace(/[^\w-]/g, '_')}_`)
    .filter((prefix) => !(`${prefix}*` in RULES))
  const byPlugin = theirs?.asksByPlugin
  const prefixes = theirs && !byPlugin ? external : []
  const serverAsks = prefixes.map((prefix) => [`${prefix}**`, 'ask'])
  for (const [key, action] of [...serverAsks, ...Object.entries(RULES)]) {
    delete permission[key]
    permission[key] = byPlugin && BUILT_IN.includes(key) ? { [PLUGIN_ASK]: action } : action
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
  const content =
    theirs && !byPlugin ? afterServerAsks(config, permission, prefixes, theirs) : undefined
  const plugin = byPlugin
    ? {
        plugin: [
          ...(config.plugin ?? []),
          [
            MCP_ASK_PLUGIN,
            { prefixes: external, ask: PLUGIN_ASK, servers: join(tmpdir(), SERVERS_FILE) },
          ],
        ],
      }
    : {}
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify(content ?? { ...config, ...plugin, permission }),
  }
}

// A rule with every `allow` turned into `ask`. A `deny` stays.
const asking = (rule) => {
  if (rule === 'deny') return rule
  if (typeof rule === 'string') return 'ask'
  return Object.fromEntries(Object.entries(rule).map(([key, action]) => [key, asking(action)]))
}

// `*`, or a run of them: every tool.
const EVERYTHING = /^\*+$/

// A rule for every tool that lets it run or ask.
const opensEverything = ([key, rule]) =>
  EVERYTHING.test(key) && rule !== 'deny' && rule?.['*'] !== 'deny'

// Whether a key can name a tool of the server, by its start or by a wildcard that fits it.
const reaches = (key, prefix) =>
  !EVERYTHING.test(key) &&
  (key.startsWith(prefix) || (/[*?]/.test(key) && prefix.startsWith(key.split(/[*?]/)[0])))

// The same pattern to OpenCode, as a key of its own, so it is read where this layer puts it.
const again = ([key, rule]) => [`${key} *`, rule]

// The tools of OpenCode's own that ask.
const BUILT_IN = ['bash', 'shell', 'edit', 'webfetch']

// A permission key is an OpenCode wildcard over tool names.
const names = (key, tool) => {
  const source = key
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
    .replace(/ \.\*$/, '( .*)?')
  return new RegExp(`^${source}$`, 's').test(tool)
}

// The patterns of several rules in the order OpenCode reads them: a later one takes its place.
const layered = (...rules) => {
  const told = {}
  for (const rule of rules)
    for (const [pattern, action] of Object.entries(
      typeof rule === 'string' ? { '*': rule } : rule,
    )) {
      delete told[pattern]
      told[pattern] = action
    }
  return told
}

// What a permission map says of one tool.
const ruleFor = (permission = {}, tool) =>
  layered(...Object.entries(permission).flatMap(([key, rule]) => (names(key, tool) ? [rule] : [])))

/**
 * The content that asks without loosening what is already denied. OpenCode applies the last
 * rule that matches, in the order each key first appears, so after each `ask` come again the
 * rules that follow the person's last `*` that does not deny, and what they say of each of
 * OpenCode's own tools that ask. Their `allow`s for these and for a server's tools become `ask`.
 */
function afterServerAsks(config, permission, prefixes, theirs) {
  const serves = (key) => prefixes.some((prefix) => reaches(key, prefix))
  const named = ([key, rule]) => [key, serves(key) ? asking(rule) : rule]
  // What OpenCode merges from their config and `permission`: a key keeps its first place.
  const merged = { ...theirs.permission }
  for (const [key, rule] of Object.entries(permission))
    merged[key] =
      typeof rule === 'object' && typeof merged[key] === 'object'
        ? { ...merged[key], ...rule }
        : rule
  const entries = Object.entries(merged).filter(([key]) => !key.endsWith('_**'))
  const rest = entries
    .slice(entries.findLastIndex(opensEverything) + 1)
    .filter(([key]) => !BUILT_IN.includes(key))
    .map(named)
  const own = (name) => theirs.agent?.[name]?.permission ?? {}
  const person = (tool) => asking(ruleFor(theirs.permission, tool))

  // `explore` and `plan` deny edits in rules read before the person's and these.
  const edits = (name, builtIn) => [
    'edit *',
    layered(builtIn, person('edit'), ruleFor(own(name), 'edit')),
  ]
  // A `*` of theirs already decides for `explore` what it may call of an MCP server.
  const denied = '*' in merged ? [] : prefixes.map((prefix) => [`${prefix}*`, 'deny'])
  const global = rest.filter(([key]) => serves(key))
  // Theirs for `explore` come last: a later rule of the same pattern takes its place.
  const explored = {}
  for (const [key, rule] of [...denied, ...global, ...Object.entries(own('explore')).map(named)]) {
    delete explored[key]
    explored[key] = rule
  }

  const agent = (name, rules) => ({
    ...config.agent?.[name],
    permission: { ...config.agent?.[name]?.permission, ...Object.fromEntries(rules) },
  })
  return {
    ...config,
    permission: {
      ...permission,
      ...Object.fromEntries(rest.map(again)),
      // A key they have would keep its place, ahead of the rules that follow it.
      ...Object.fromEntries(
        BUILT_IN.map((tool) => [
          `${tool} *` in merged ? `${tool}**` : `${tool} *`,
          layered('ask', person(tool)),
        ]),
      ),
    },
    agent: {
      ...config.agent,
      explore: agent('explore', [...Object.entries(explored).map(again), edits('explore', 'deny')]),
      // Its plan files stay writable, after a question like every other edit.
      plan: agent('plan', [edits('plan', { '*': 'deny', '*opencode/plans/*.md': 'ask' })]),
    },
  }
}

// The keys `opencode debug config` hides the values of, and its mark for a hidden one.
const HIDDEN_VALUE = '***'

// As OpenCode writes a path pattern in its flat list of rules.
const expanded = (pattern, home) => pattern.replace(/^(~(?=$|\/)|\$HOME)/, () => home)

/**
 * OpenCode's merged config for `cwd`, without the content Nuphos adds; undefined if it cannot
 * be read. It can hold secrets, so neither it nor the command's errors are logged. `--pure`
 * loads no plugin: a project's plugin does not run for this, and can leave the command hanging.
 */
export async function openCodeConfig(executable, env, cwd) {
  // The command can exit while OpenCode is still installing plugin packages and leave the locks
  // in its state folder, which the session would then wait for. Each read gets its own folder.
  const run = async (args) => {
    const state = await mkdtemp(join(tmpdir(), 'nuphos-opencode-state-'))
    try {
      const launch = cmdShell(executable, args)
      const { stdout } = await promisify(execFile)(launch.file, launch.args, {
        cwd,
        env: { ...env, XDG_STATE_HOME: state },
        shell: launch.shell,
        timeout: 20_000,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      })
      return stdout
    } finally {
      await rm(state, { recursive: true, force: true }).catch(() => {})
    }
  }
  const read = async (...args) => JSON.parse(await run(['debug', ...args, '--pure']))
  try {
    const config = await read('config')
    let rules
    // It hides a value whose key looks like a secret's name, a rule's action among them; the
    // agent's flat list of rules has those.
    const action = async (key, pattern, value) => {
      if (value !== HIDDEN_VALUE) return value
      rules ??= await read('agent', 'general').then(
        (agent) => agent.permission,
        () => [],
      )
      const home = env.USERPROFILE ?? env.HOME ?? homedir()
      const written = expanded(pattern, home)
      const rule = rules.findLast((found) => found.permission === key && found.pattern === written)
      return rule?.action ?? 'deny'
    }
    const actions = async (permission) => {
      const shown = {}
      for (const [key, rule] of Object.entries(permission ?? {})) {
        if (typeof rule !== 'object') {
          shown[key] = await action(key, '*', rule)
          continue
        }
        shown[key] = {}
        for (const [pattern, value] of Object.entries(rule))
          shown[key][pattern] = await action(key, pattern, value)
      }
      return shown
    }
    const agent = async (name) => ({
      permission: await actions(config.agent?.[name]?.permission),
    })
    return {
      ...(config.model && { model: config.model }),
      ...(config.default_agent && { default_agent: config.default_agent }),
      permission: await actions(config.permission),
      agent: { explore: await agent('explore'), plan: await agent('plan') },
    }
  } catch {
    // 2.x has no `--pure`.
    const version = await run(['--version']).catch(() => '')
    return /(?:^|\s)v?2\.\d/.test(version) ? { asksByPlugin: true } : undefined
  }
}

// What OpenCode itself writes into a project's `.opencode`; none of it runs anything.
const OPENCODE_WRITES = new Set([
  '.gitignore',
  'bun.lock',
  'node_modules',
  'package.json',
  'package-lock.json',
  'plans',
])

const entries = (directory) => {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}

/**
 * Whether `directory` or a folder above it has OpenCode settings of its own, which can run
 * programs. The `.opencode` in `home` is the person's own, loaded for every folder.
 */
export function openCodeProjectConfig(directory, home) {
  const own = [home, realPath(home)]
  const has = (at) => {
    if (['opencode.json', 'opencode.jsonc'].some((name) => existsSync(join(at, name)))) return true
    if (
      !own.includes(at) &&
      entries(join(at, '.opencode')).some((name) => !OPENCODE_WRITES.has(name))
    )
      return true
    return dirname(at) !== at && has(dirname(at))
  }
  // OpenCode reads the folders above where a link leads, not only those above the link.
  return has(resolve(directory)) || has(realPath(directory))
}

const realPath = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

// The folder a conversation's person allowed OpenCode's project settings in, by session.
const approvalFile = (home, sessionId) =>
  join(home, '.local', 'share', 'nuphos', 'opencode-allowed', basename(sessionId))

export function openCodeAllowed(home, sessionId, directory) {
  try {
    return readFileSync(approvalFile(home, sessionId), 'utf8') === realPath(directory)
  } catch {
    return false
  }
}

export function allowOpenCode(home, sessionId, directory) {
  const file = approvalFile(home, sessionId)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, realPath(directory), { mode: 0o600 })
}

/**
 * The model a session opened on while nobody had named one, kept by session. The backend stores
 * what a session reports and sends it back, which would read as a choice over the folder's own.
 * `null` forgets it; no `model` reads it.
 */
export function openCodeUnchosenModel(home, sessionId, model) {
  const file = join(home, '.local', 'share', 'nuphos', 'opencode-unchosen', basename(sessionId))
  if (model === null) return rmSync(file, { force: true })
  if (model) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    return writeFileSync(file, model, { mode: 0o600 })
  }
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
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

/**
 * Takes a refused prompt back out of OpenCode's history. OpenCode stores a prompt before it asks
 * the model and keeps it when the model refuses, so a message sent again until the allowance
 * resets would add a copy each time, until the history no longer fits the model nor its own
 * compaction. A turn that wrote anything or ran a tool stays. So does one that failed for
 * anything but a 402 or 429, unless `cancelled` for its refusal. Says whether the prompt is gone.
 */
export async function forgetOpenCodePrompt(endpoint, sessionId, directory, since, cancelled) {
  const query = new URLSearchParams(directory ? { directory } : {})
  const call = async (path, method, params = query) => {
    const response = await fetch(
      `http://127.0.0.1:${endpoint.port}/session/${sessionId}/message${path}?${params}`,
      {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`opencode:${endpoint.password}`).toString('base64')}`,
        },
        signal: AbortSignal.timeout(1500),
      },
    )
    if (!response.ok) throw new Error(`OpenCode answered ${String(response.status)}`)
    return await response.json()
  }
  try {
    const recent = await call('', 'GET', new URLSearchParams([...query, ['limit', '20']]))
    const turn = recent.filter(({ info }) => info.time.created >= since)
    const answered = turn.some(
      ({ info, parts }) =>
        info.role === 'assistant' &&
        parts.some(({ type }) => ['text', 'reasoning', 'tool'].includes(type)),
    )
    const refused =
      cancelled || turn.some(({ info }) => [402, 429].includes(info.error?.data?.statusCode))
    if (!turn.length || answered || !refused) return false
    for (const { info } of turn.reverse()) await call(`/${info.id}`, 'DELETE')
    return true
  } catch {
    return false
  }
}

// Uncut: the backend masks a turn timing's text before it cuts it.
const trimmed = (text) => (typeof text === 'string' && text.trim()) || undefined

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
        ...(trimmed(properties.status.message)
          ? { message: trimmed(properties.status.message) }
          : {}),
      },
    }
  if (event.type === 'session.error' && properties.error) {
    const { name, data } = properties.error
    return {
      error: {
        ...(typeof name === 'string' ? { name } : {}),
        ...(trimmed(data?.message) ? { message: trimmed(data.message) } : {}),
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
