#!/usr/bin/env node
// The Nuphos layer for agents that ship their own ACP server (Grok Build, Google
// Antigravity, OpenCode, Hermes Agent, DeepSeek Harness, Cursor, CodeBuddy, MiniMax Code, GitHub Copilot, Oh My Pi, and the custom agent a
// computer's owner names), and for Pi behind the pi-acp adapter. Claude Code and Codex get this layer by patching their Node adapters;
// a native binary cannot be patched, so this process sits in front of it instead and
// passes every frame through, except where a Nuphos session needs something:
//
// - The conversation's environment. OpenAB starts one agent process per session, so
//   the agent is respawned once with the session's env and CLI home before its first
//   session/new, load or resume. The agent's own login stays in the runtime home.
//   A Cursor agent OpenAB keeps warm for the next session takes the env in place instead.
// - The team's skills, the runtime defaults and the MCP credential bridge, exactly as
//   the patched adapters apply them.
// - Nuphos's instructions, in whatever form the agent accepts them.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, relative } from 'node:path'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { emptyReplies, providerEnv, refuseSchedule } from './antigravity-provider.mjs'
import { cmdShell } from './cmd-shell.mjs'
import {
  copilotHeldCalls,
  copilotMcpNames,
  copilotOffers,
  copilotRefusal,
} from './copilot-session.mjs'
import { hermesProfile } from './hermes-session.mjs'
import { minimaxRegion } from './minimax-auth.mjs'
import {
  aliasedServerName,
  assignMcpServerAliases,
  NUPHOS_SERVER,
  NUPHOS_TOOLS,
} from './mcp-aliases.mjs'
import { nuphosBridgeMcpServers } from './mcp-bridge-config.mjs'
import {
  allowOpenCode,
  openCodeAllowed,
  openCodeBuild,
  openCodeConfig,
  openCodeEndpoint,
  openCodeEvents,
  openCodeParent,
  openCodeToolInput,
  openCodePermissionReply,
  openCodeInitializeCache,
  openCodePermissions,
  openCodeProjectConfig,
  openCodeRefusal,
  forgetOpenCodePrompt,
  offerOpenCodeServers,
  openCodeTurnEvent,
  openCodeUnchosenModel,
} from './opencode-session.mjs'
import { piAgentDir, piTurnError, redactKeys, writePiMcpServers } from './pi-session.mjs'
import { nuphosProcessDeathMessage } from './process-death.mjs'
import { nuphosProxyFetch } from './reply-images.mjs'
import { nuphosApplyRuntimeDefaults, nuphosSyncRuntimeSkills } from './runtime-defaults.mjs'
import { nuphosSessionHomeEnv } from './session-home.mjs'

export const SESSION_META = 'ai.nuphos/session'
// The env OpenAB gives a session's process at spawn, sent here when it hands the session a
// process it started earlier (`[pool] prewarm`).
export const SPAWN_ENV_META = 'ai.nuphos/spawnEnv'
const ADOPT_PRELOAD = new URL('./agent-adopt.mjs', import.meta.url).href

// Same principal-scoped keys the Codex adapter forwards; nothing else in the
// session's env reaches the agent.
const SESSION_ENV = new Set([
  'NUPHOS_TOKEN',
  'NUPHOS_BACKEND_URL',
  'NUPHOS_TEAM_ID',
  'TEAM',
  'NUPHOS_SESSION_ID',
  'NUPHOS_SESSION_ACTOR',
  'NUPHOS_SESSION_HOME_EPOCH',
  'NUPHOS_PLAN_API_BASE',
  'NUPHOS_PLAN_API_TOKEN',
  // The backend clears these for a selected connector, so the runtime's own do
  // not beat it. Codex needs none of them: its shells inherit nothing.
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_PROFILE',
  'GH_TOKEN',
  'GITHUB_TOKEN',
])

function customArgs(json) {
  try {
    const args = JSON.parse(json ?? '[]')
    return Array.isArray(args) ? args.filter((arg) => typeof arg === 'string') : []
  } catch {
    return []
  }
}

/** The owner's variables for the program, a JSON object. Only its own process gets them, last of
 *  all: a name such as NODE_OPTIONS or HOME then means what the owner wrote, and nothing else runs with it. */
function customEnv(json) {
  try {
    const env = Object.entries(JSON.parse(json ?? '{}') ?? {})
    return Object.fromEntries(env.filter(([, value]) => typeof value === 'string'))
  } catch {
    return {}
  }
}

// The calls an automatic turn may make on the channel that woke it.
const CHANNEL_TOOLS = ['channel_read', 'channel_post', 'channel_set_instructions', 'message_react']

// Grok runs every MCP tool through its own `use_tool`, so a permission request names the
// tool and nests its input where the backend does not read them. The channel tools are named
// and put in the shape it reads.
function grokChannelCall(message, aliases) {
  const call = message.method === 'session/request_permission' && message.params.toolCall
  const own = aliasedServerName(aliases, 'nuphos-tools')
  const tool =
    own &&
    call?._meta?.['x.ai/tool']?.name === 'use_tool' &&
    CHANNEL_TOOLS.find((name) => call.rawInput?.tool_name === `${own}__${name}`)
  if (tool) {
    call.name = call.title = `mcp__nuphos-tools__${tool}`
    call.rawInput = call.rawInput.tool_input
  }
  return message
}

// CodeBuddy runs an MCP tool through its own `DeferExecuteTool` and asks with that name alone, so
// a channel tool is named here and its input put in the shape the backend reads.
function codebuddyChannelCall(message) {
  const call = message.method === 'session/request_permission' && message.params.toolCall
  if (
    call?._meta?.['codebuddy.ai/toolName'] === 'DeferExecuteTool' &&
    CHANNEL_TOOLS.some((tool) => call.rawInput?.toolName === `mcp__nuphos-tools__${tool}`)
  ) {
    call.name = call.title = call.rawInput.toolName
    call.rawInput = call.rawInput.params
  }
  return message
}

// Oh My Pi announces an MCP call as `mcp__<server>_<tool>`, dashes as underscores, and asks about
// it by its id alone; one its shell runs it asks about as `<server>/<tool>`, under an `omp-side:`
// id of its own. The channel tools are named here as the backend reads them.
function ompChannelCall(message, aliases) {
  const call =
    message.method === 'session/request_permission'
      ? message.params.toolCall
      : message.params?.update?.sessionUpdate === 'tool_call' && message.params.update
  const own = aliasedServerName(aliases, 'nuphos-tools')
  const tool =
    own &&
    call &&
    CHANNEL_TOOLS.find((name) =>
      call.name === undefined
        ? call.toolCallId?.startsWith('omp-side:') && call.title === `${own}/${name}`
        : call.name === `mcp__${own.replaceAll('-', '_')}_${name}`,
    )
  if (tool) call.name = call.title = `mcp__nuphos-tools__${tool}`
  return message
}

// Cursor refuses a folder it was not told to trust, and ACP has no way to ask. --trust also loads
// that folder's hooks and MCP servers; its .cursor/cli.json permissions stay off. Releases before
// 2026.05.16 have no --disable-project-configs, and no trust check either: they get neither.
function cursorTrustFlags(env) {
  const launch = cmdShell(env.NUPHOS_AGENT_EXECUTABLE || 'cursor-agent', ['--version'])
  const { stdout } = spawnSync(launch.file, launch.args, {
    env,
    shell: launch.shell,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  const version = /^\d{4}\.\d\d\.\d\d/.exec(stdout ?? '')?.[0]

  return version && version < '2026.05.16' ? [] : ['--trust', '--disable-project-configs']
}

export const PROVIDERS = {
  grok: {
    name: 'Grok Build',
    // --no-leader keeps tools in this process, so they run with this session's env
    // rather than in a leader shared by every conversation.
    command: ['grok', 'agent', '--no-leader', 'stdio'],
    home: (runtimeHome) => ({
      GROK_HOME: join(runtimeHome, '.grok'),
      GROK_DISABLE_AUTOUPDATER: '1',
    }),
    // Appended to Grok's own system prompt.
    instruct: (meta, text) => ({ ...meta, rules: text }),
    // Grok answers before it connects a session's MCP servers. It reports the connecting
    // (also on a load whose servers changed) and then that they have all settled.
    mcpConnecting: '_x.ai/mcp/init_progress',
    mcpReady: '_x.ai/mcp_initialized',
    // Grok closes every turn, including scheduled wakeups, with `turn_completed`.
    autonomousTurns: true,
    // The open renames our tools server — the only one of ours its hooks answer
    // about — and offers answers by the frame's own session's map.
    mcpAliases: { matcher: NUPHOS_TOOLS },
    offers: (message, later, session) => [grokChannelCall(message, session.aliases)],
  },
  antigravity: {
    name: 'Antigravity',
    command: (env) => [
      'agy',
      'acp',
      '--process-per-session',
      '--gemini-dir',
      join(env.NUPHOS_AGENT_HOME, '.gemini'),
    ],
    // Where it writes the schema of each MCP tool it loads lazily: see readsOwnToolSchema.
    toolSchemas: (env) => join(env.NUPHOS_AGENT_HOME, '.gemini', 'antigravity-cli', 'mcp'),
    // A Gemini API key or Google Cloud project the sign-in saved reaches only this process;
    // what the runtime's own environment sets wins.
    home: (runtimeHome, _session, runtimeEnv) => {
      refuseSchedule(runtimeHome)
      return {
        NUPHOS_AGENT_HOME: runtimeHome,
        ...Object.fromEntries(
          Object.entries(providerEnv(runtimeHome, runtimeEnv)).filter(
            ([key]) => runtimeEnv[key] === undefined,
          ),
        ),
      }
    },
    // Reuse the existing first-prompt instruction path.
    instruct: null,
    // Keep separate Nuphos turns separate: native ACP treats overlapping prompts as steering.
    serialPrompts: true,
    // Forward OpenAB `_session/steering` as an overlapping `session/prompt`, swallowing the
    // superseded prompt response as injection acknowledgement and handing the turn id forward.
    promptSteering: true,
    stuck: (env, sessionId) => emptyReplies(env.NUPHOS_AGENT_HOME, sessionId),
  },
  opencode: {
    name: 'OpenCode',
    command: ['opencode', 'acp'],
    home: (providerHome, sessionHome, env, session, opened) => ({
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      // Its errors name the cause only in its log (runShim's readAgentLog).
      OPENCODE_PRINT_LOGS: '1',
      // Until the conversation allows the folder's own OpenCode settings.
      ...(opened && !opened.ask ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }),
      // SQLite gets the path as written, and Windows refuses one of about 260 characters. The
      // link in a conversation's home is often longer, so name the file it leads to (#8349).
      ...(process.platform === 'win32' && sessionHome && !env.OPENCODE_DB
        ? { OPENCODE_DB: join(providerHome, '.local', 'share', 'opencode', 'opencode.db') }
        : {}),
      ...openCodePermissions(env, session?.NUPHOS_HIDDEN_SKILLS, opened?.mcpServers),
    }),
    // What a session opens with that OpenCode only reads when it starts, so another value needs
    // another process: the MCP servers' rules, the project settings and the hidden skills.
    opened: (params, providerHome) => {
      const cwd = params?.cwd ?? process.cwd()
      return {
        mcpServers: (params?.mcpServers ?? []).map((server) => server.name).sort(),
        // The folder to ask about before the session's first prompt.
        ask:
          openCodeProjectConfig(cwd, providerHome) &&
          !openCodeAllowed(providerHome, params?.sessionId ?? '', cwd)
            ? cwd
            : undefined,
      }
    },
    allow: allowOpenCode,
    unchosenModel: openCodeUnchosenModel,
    // What an allowed folder's own settings choose. A session OpenCode opened before they were
    // allowed keeps the person's defaults, so these are set on it each time it opens.
    folderDefaults: async (env, { providerHome, runtimeEnv, cwd, readConfig }) => {
      if (!openCodeProjectConfig(cwd, providerHome)) return undefined
      const read = (extra) =>
        readConfig(
          env.NUPHOS_AGENT_EXECUTABLE || 'opencode',
          { ...env, OPENCODE_CONFIG_CONTENT: runtimeEnv.OPENCODE_CONFIG_CONTENT ?? '', ...extra },
          cwd,
        )
      const [folder, person] = await Promise.all([
        read(),
        read({ OPENCODE_DISABLE_PROJECT_CONFIG: '1' }),
      ])
      const set = (key) => (folder?.[key] === person?.[key] ? undefined : folder?.[key])
      return { model: set('model'), mode: set('default_agent') }
    },
    // Another directory needs another process too: its config the rules follow.
    boundTo: (session, opened, cwd) =>
      JSON.stringify([session?.NUPHOS_HIDDEN_SKILLS ?? '', opened, cwd]),
    // The rules that ask are written after the person's, so those are read first.
    prepare: async (env, { runtimeEnv, session, mcpServers, cwd, readConfig }) => {
      const theirs = await readConfig(
        env.NUPHOS_AGENT_EXECUTABLE || 'opencode',
        { ...env, OPENCODE_CONFIG_CONTENT: runtimeEnv.OPENCODE_CONFIG_CONTENT ?? '' },
        cwd,
      )
      if (!theirs) return env
      const hidden = session?.NUPHOS_HIDDEN_SKILLS
      return { ...env, ...openCodePermissions(runtimeEnv, hidden, mcpServers, theirs) }
    },
    // OpenCode keeps its login (auth.json) and its sessions in XDG_DATA_HOME/opencode,
    // and provider settings such as Bedrock's region in XDG_CONFIG_HOME/opencode. Only
    // those directories are shared with the runtime home; the rest of the XDG
    // directories stays the conversation's own, as for every other tool.
    shared: [join('.local', 'share', 'opencode'), join('.config', 'opencode')],
    // No system prompt parameter over ACP: the instructions lead the first prompt.
    instruct: null,
    // A prompt sent while a turn runs joins that turn instead of starting its own.
    serialPrompts: true,
    // A refused turn never ends on its own: see opencode-session.mjs.
    refusal: true,
    // Its `initialize` answer is kept, so only the session's own process starts: see
    // openCodeInitializeCache.
    cachedInitialize: true,
    // OpenCode 1.x connects a session's MCP servers before it opens the session, and those that
    // never answer hold it about 60 s. On 2.x they would hold the first prompt. See
    // silentMcpServers.
    probeMcp: true,
    offerMcp: offerOpenCodeServers,
  },
  hermes: {
    name: 'Hermes Agent',
    command: ['hermes', 'acp'],
    // A profile, and so a background daemon, of the session home's own: see hermes-session.mjs.
    home: (runtimeHome, sessionHome, runtimeEnv) => ({
      HERMES_HOME: hermesProfile(
        runtimeHome,
        sessionHome ?? runtimeHome,
        process.cwd(),
        // Only a computer's runtime names its agent home.
        Boolean(runtimeEnv.NUPHOS_AGENT_HOME),
      ),
    }),
    // Hermes reads no _meta: the instructions lead the first prompt.
    instruct: null,
    serialPrompts: true,
  },
  dsh: {
    name: 'DeepSeek Harness',
    command: ['dsh', '--profile', 'acp'],
    // Its login (.credentials.yaml), profiles and sessions, in the runtime home.
    home: (runtimeHome) => ({ DSH_HOME: join(runtimeHome, '.dsh') }),
    instruct: null,
    serialPrompts: true,
    // DSH resumes a session without replaying it, and has no session/load; OpenAB only
    // loads, so a load is sent as a resume.
    loadAsResume: true,
    // DSH opens no session when one of its MCP servers fails to connect: see failedMcpServer.
    mcpFailFast: true,
  },
  cursor: {
    name: 'Cursor',
    // `cursor-agent`, not its shorter name `agent`, which other CLIs also install.
    command: (env) => ['cursor-agent', ...cursorTrustFlags(env), 'acp'],
    // Its login as a file (cursor-login.mjs), not in a keychain every home shares.
    home: () => ({ AGENT_CLI_CREDENTIAL_STORE: 'file' }),
    // The login and settings: ~/.cursor on macOS, ~/.config/cursor elsewhere.
    shared: ['.cursor', join('.config', 'cursor')],
    instruct: null,
    serialPrompts: true,
    // Its first session/new in a process waits seconds on Cursor's backend, the next ones do not.
    warm: true,
  },
  codebuddy: {
    name: 'CodeBuddy',
    command: ['codebuddy', '--acp'],
    home: () => ({}),
    // Its login file (codebuddy-login.mjs), always under the OS home, never XDG's directories.
    shared: [
      join(
        process.platform === 'darwin'
          ? join('Library', 'Application Support')
          : join('.local', 'share'),
        'CodeBuddyExtension',
        'Data',
        'Public',
        'auth',
      ),
    ],
    instruct: null,
    serialPrompts: true,
    offers: (message) => [codebuddyChannelCall(message)],
  },
  minimax: {
    name: 'MiniMax Code',
    command: ['mcode', 'acp'],
    // Its login and sessions (minimax-login.mjs) stay in the runtime's home: the CLI files its
    // login under the path of its data directory, so it does not find it through a link.
    // The signed-in region too: by itself the CLI may take the other one.
    home: (providerHome) => {
      const region = minimaxRegion(providerHome)

      return {
        MINIMAX_DATA_DIR: join(providerHome, '.minimax'),
        ...(region ? { MAVIS_REGION: region } : {}),
      }
    },
    instruct: null,
    serialPrompts: true,
  },
  copilot: {
    name: 'GitHub Copilot',
    command: ['copilot', '--acp', '--stdio'],
    // The home's .copilot even when the owner's env names another one. Copilot signs in with
    // any GitHub token in its env ahead of its own login, so a GitHub connector's token would
    // replace the Copilot account (or fail, being no Copilot token); its shells go without it.
    // An owner's COPILOT_ALLOW_ALL would approve every tool without asking the conversation
    // (copilot-session.mjs), and the CLI does not update itself under a running session.
    home: (runtimeHome, sessionHome) => ({
      COPILOT_HOME: join(sessionHome ?? runtimeHome, '.copilot'),
      COPILOT_GITHUB_TOKEN: undefined,
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
      COPILOT_ALLOW_ALL: '',
      COPILOT_AUTO_UPDATE: 'false',
    }),
    // Its login, settings and sessions (copilot-login.mjs), under the OS home.
    shared: ['.copilot'],
    instruct: null,
    serialPrompts: true,
    refuse: copilotRefusal,
    // The open renames every server of ours under a name no configuration has,
    // and notes every named server in the session's map so a call of any of them
    // is read back as its own name.
    mcpAliases: { matcher: NUPHOS_SERVER, recordAll: true },
    offers: (message, later, session) => copilotMcpNames(copilotOffers(message), later, session),
    unsent: copilotHeldCalls,
  },
  omp: {
    name: 'Oh My Pi',
    // Its default approves MCP tools, file writes and code by itself; this asks the conversation.
    command: ['omp', 'acp', '--approval-mode', 'always-ask'],
    // Its credential store (agent.db), settings and sessions, under the OS home. Oh My Pi also
    // reads Pi's PI_CODING_AGENT_DIR, which a computer set up for Pi may have, so its agent
    // directory is pinned to its own one there.
    // omp-config.yml comes last, over the user's own settings and any files the env names.
    home: (runtimeHome, _sessionHome, runtimeEnv) => ({
      PI_CODING_AGENT_DIR: join(runtimeHome, '.omp', 'agent'),
      PI_CONFIG_FILES: [
        runtimeEnv.PI_CONFIG_FILES,
        fileURLToPath(new URL('./omp-config.yml', import.meta.url)),
      ]
        .filter(Boolean)
        .join(delimiter),
    }),
    shared: ['.omp'],
    // No system prompt parameter over ACP: the instructions lead the first prompt.
    instruct: null,
    serialPrompts: true,
    // The open renames our tools server — the only one of ours its hooks answer
    // about — and offers answers by the frame's own session's map.
    mcpAliases: { matcher: NUPHOS_TOOLS },
    offers: (message, later, session) => [ompChannelCall(message, session.aliases)],
  },
  custom: {
    name: 'Custom agent',
    // The program the computer's owner named (NUPHOS_AGENT_EXECUTABLE) and its arguments, a JSON array.
    command: (env) => ['custom-agent', ...customArgs(env.NUPHOS_AGENT_ARGS)],
    home: () => ({}),
    childEnv: ({ NUPHOS_AGENT_ENV: own, ...env }) => ({ ...env, ...customEnv(own) }),
    instruct: null,
    serialPrompts: true,
  },
  pi: {
    name: 'Pi',
    // Pi speaks its own RPC, not ACP: pi-acp, installed beside this file, runs the CLI.
    adapter: true,
    command: [
      process.execPath,
      fileURLToPath(new URL('./node_modules/pi-acp/dist/index.js', import.meta.url)),
    ],
    // An agent directory of the session home's own: see pi-session.mjs.
    home: (runtimeHome, sessionHome, runtimeEnv) => ({
      PI_CODING_AGENT_DIR: piAgentDir(runtimeHome, sessionHome ?? runtimeHome),
      PI_ACP_PI_COMMAND: runtimeEnv.NUPHOS_AGENT_EXECUTABLE || 'pi',
    }),
    // pi-acp passes a session's MCP servers nowhere; Pi reads them from its agent directory.
    mcpServers: (env, servers) => writePiMcpServers(env.PI_CODING_AGENT_DIR, servers),
    // pi-acp ends a failed turn as if Pi had replied; Pi's session file says why it failed.
    turnError: (env, sessionId) => piTurnError(env.PI_CODING_AGENT_DIR, sessionId),
    instruct: null,
    serialPrompts: true,
  },
}

// Antigravity loads MCP tools lazily: it writes each tool's schema to `<server>/<tool>.json`
// in its own directory and, in some releases, asks before reading one. Refusing the read ends
// the turn before the tool is called, so the shim, which can tell where the file really is,
// allows a read that resolves to one of those files and nothing else.
export function readsOwnToolSchema(toolCall, directory) {
  const path = toolCall?.rawInput?.Path
  if (!directory || toolCall.kind !== 'read' || typeof path !== 'string' || !isAbsolute(path))
    return false
  try {
    const inside = relative(realpathSync(directory), realpathSync(path))
    return /^\w[\w.-]*[\\/][\w-]+\.(json|md)$/u.test(inside)
  } catch {
    return false
  }
}

export function sessionContext(params) {
  const context = params?._meta?.[SESSION_META]
  return context && typeof context === 'object' ? context : undefined
}

const agentHome = (runtimeEnv) => runtimeEnv.NUPHOS_AGENT_HOME || runtimeEnv.HOME || homedir()

export function agentEnv(provider, context, runtimeEnv = process.env, opened) {
  const providerHome = agentHome(runtimeEnv)
  const env = Object.fromEntries(
    Object.entries(context?.env ?? {}).filter(
      ([key, value]) => SESSION_ENV.has(key) && typeof value === 'string',
    ),
  )
  const sessionHome = nuphosSessionHomeEnv(env, runtimeEnv)
  if (sessionHome.NUPHOS_SESSION_HOME)
    for (const path of PROVIDERS[provider].shared ?? [])
      shareFromRuntimeHome(path, sessionHome.NUPHOS_SESSION_HOME, providerHome)
  // The provider's home stays pinned to NUPHOS_AGENT_HOME (or HOME in cloud images),
  // while session homes live under runtimeEnv.HOME so preview and reclaim share one root.
  return {
    ...runtimeEnv,
    ...env,
    HOME: providerHome,
    ...(runtimeEnv.USERPROFILE !== undefined ? { USERPROFILE: providerHome } : {}),
    ...sessionHome,
    ...PROVIDERS[provider].home(
      providerHome,
      sessionHome.NUPHOS_SESSION_HOME,
      runtimeEnv,
      context?.env,
      opened,
    ),
  }
}

/** Links `path` in the conversation's home to the same path in the runtime's home. */
function shareFromRuntimeHome(path, sessionHome, runtimeHome) {
  const link = join(sessionHome, path)
  const target = join(runtimeHome, path)
  mkdirSync(target, { recursive: true, mode: 0o700 })
  mkdirSync(dirname(link), { recursive: true, mode: 0o700 })
  const existing = lstatSync(link, { throwIfNoEntry: false })
  if (existing && !existing.isSymbolicLink()) return // The conversation's own directory.
  try {
    if (realpathSync(link) === realpathSync(target)) return
  } catch {} // Not linked yet, or the runtime it led to was removed.
  try {
    // The conversation last ran on another runtime of this agent, with its own login.
    if (existing) unlinkSync(link)
    // A junction on Windows, where a symlink needs Developer Mode or an administrator.
    symlinkSync(target, link, 'junction')
  } catch (error) {
    // Unshared, the agent starts without the runtime's login there; the turn still runs.
    process.stderr.write(
      `nuphos: could not share ${path} with the runtime home: ${error.message}\n`,
    )
  }
}

// The lifecycle the backend reads for every agent, as the Claude adapter is patched
// to report it: active while a turn runs, idle once it ends. A turn the agent starts
// on its own (a Grok scheduler wakeup) opens and closes with it too.
const TURN_OPENERS = new Set([
  'user_message_chunk',
  'agent_thought_chunk',
  'agent_message_chunk',
  'tool_call',
])

export function sessionState(sessionId, state) {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'session_info_update',
        _meta: { 'ai.nuphos/sessionState': { state } },
      },
    },
  }
}

// ACP lets a select group its choices (DeepSeek Harness groups models by provider), but
// OpenAB and Nuphos read one list, so the groups' choices are lifted into it.
function ungroup(configOptions) {
  if (!Array.isArray(configOptions)) return
  for (const option of configOptions)
    if (Array.isArray(option?.options))
      option.options = option.options.flatMap((choice) => choice?.options ?? [choice])
}

const isModel = (option) => option?.category === 'model' || option?.id === 'model'

function currentModel(configOptions) {
  if (!Array.isArray(configOptions)) return undefined
  const model = configOptions.find(isModel)
  return typeof model?.currentValue === 'string' ? model.currentValue : undefined
}

// Updates that describe the session rather than a turn's progress.
const SESSION_UPDATES = new Set([
  'available_commands_update',
  'config_option_update',
  'current_mode_update',
  'session_info_update',
])

/**
 * Where a prompt's time went, as milliseconds from the prompt reaching the agent: its first
 * update, the first tool call, that tool running and its result. `first` is sent just before
 * the agent's first update reaches the client, `end` just before the prompt's answer.
 */
export function turnTiming(sessionId, phase, timing, now = Date.now()) {
  const since = (at) => (at === undefined ? undefined : at - timing.sentAt)
  const fields = {
    phase,
    model: timing.model,
    firstEventKind: timing.firstEventKind,
    promptToFirstEventMs: since(timing.firstEventAt),
    promptToFirstToolCallMs: since(timing.firstToolCallAt),
    promptToFirstToolRunningMs: since(timing.firstToolRunningAt),
    promptToFirstToolResultMs: since(timing.firstToolResultAt),
    turnMs: phase === 'end' ? now - timing.sentAt : undefined,
    retries: timing.retries,
    retryMessage: timing.retryMessage,
    error: timing.error,
  }
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'session_info_update',
        _meta: {
          'ai.nuphos/turnTiming': Object.fromEntries(
            Object.entries(fields).filter(([, value]) => value !== undefined),
          ),
        },
      },
    },
  }
}

function toolUpdate(sessionId, toolCallId, status, meta) {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'tool_call_update', toolCallId, status, _meta: meta },
    },
  }
}

// The agent and every process under it, by name and age only: never their arguments.
export function processTree(
  root,
  list = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,etime=,comm='], { encoding: 'utf8' }),
) {
  let rows
  try {
    rows = list()
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .filter((fields) => fields.length >= 4)
      .map(([pid, ppid, age, ...name]) => ({
        pid: Number(pid),
        ppid: Number(ppid),
        age,
        name: basename(name.join(' ')),
      }))
  } catch {
    return undefined
  }
  const tree = rows.filter((row) => row.pid === root)
  for (let i = 0; i < tree.length; i++) tree.push(...rows.filter((row) => row.ppid === tree[i].pid))
  return tree
}

function mergeUsage(first, second) {
  if (!first) return second
  if (!second) return first
  const merged = { ...first }
  for (const [key, value] of Object.entries(second)) {
    merged[key] =
      typeof value === 'number' && typeof merged[key] === 'number' ? merged[key] + value : value
  }
  return merged
}

// How often a working subagent is reported, well inside the runtime's inactivity timeout.
const SUBAGENT_REPORT_MS = 30_000
// The servers a failed one is never dropped from: without them the session has no Nuphos tools.
const NUPHOS_MCP_SERVERS = new Set(['nuphos-tools', 'nuphos-credentials'])

// DeepSeek Harness's tool namespace for an ACP server name (normalizeServerName in dsh-acp).
function dshServerName(name) {
  if (/^[A-Za-z0-9_-]{1,32}$/u.test(name)) return name
  const slug =
    name
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9_-]+/gu, '_')
      .replace(/^_+|_+$/gu, '')
      .slice(0, 20) || 'server'
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 8)
  return `${slug}_${digest}`.slice(0, 32)
}

/**
 * The session's custom MCP server whose failed start made DeepSeek Harness refuse to open the
 * session, or undefined. DSH mounts every ACP MCP server with failOnStartupError, so a single
 * unreachable server fails session/new and session/resume, where other agents drop it.
 */
export function failedMcpServer(error, servers) {
  const text = `${error?.message ?? ''}\n${error?.data?.details ?? ''}`
  const name =
    /mcp-client\(([A-Za-z0-9_-]{1,32})\): initial connection or tool synchronization failed/u.exec(
      text,
    )?.[1]
  if (!name) return undefined
  return servers.find(
    (server) => !NUPHOS_MCP_SERVERS.has(server?.name) && dshServerName(server.name) === name,
  )
}

// The HTTP MCP servers that leave a handshake unanswered for `timeoutMs`. Any answer, an error
// too, and any quicker failure keep a server: the agent is done with those at once.
async function silentMcpServers(servers, timeoutMs) {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'nuphos', version: '1' },
    },
  })
  const silent = await Promise.all(
    servers.map(async (server) => {
      if (!server.url) return
      const signal = AbortSignal.timeout(timeoutMs)
      const headers = {
        ...Object.fromEntries((server.headers ?? []).map(({ name, value }) => [name, value])),
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      }
      try {
        // The server's own first response is the answer: no redirect is followed, no body read.
        const response = await nuphosProxyFetch(server.url, {
          method: 'POST',
          headers,
          body,
          signal,
          redirect: 'manual',
        })
        await response.body?.cancel()
      } catch {
        if (signal.aborted) return server
      }
    }),
  )
  return silent.filter(Boolean)
}

// Worded and listed as the backend's MCP server notices (appendMcpServerNotices).
function mcpServerNotice(prompt, names, why) {
  const block = [
    '## Custom MCP servers',
    '',
    ...names.map((name) => `- ${name} was not added: ${why}`),
  ].join('\n')
  return prompt ? `${prompt}\n\n${block}` : block
}

export function instructionsBlock(text) {
  return { type: 'text', text: `<nuphos-instructions>\n${text}\n</nuphos-instructions>` }
}

/**
 * Why the session's bridged `nuphos-tools` server cannot list its tools, or undefined when it
 * can (or the session has none). An agent quietly drops an MCP server that fails, so the session
 * would open without the Nuphos tools and no one would learn why.
 */
export function nuphosToolsProblem(servers, timeoutMs = 15_000) {
  const server = servers.find((s) => s?.name === 'nuphos-tools' && s.command)
  if (!server) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const child = spawn(server.command, server.args ?? [], {
      env: Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value])),
      windowsHide: true,
    })
    let stderr = ''
    const done = (problem) => {
      clearTimeout(timer)
      child.kill()
      resolve(problem)
    }
    const timer = setTimeout(() => done(`no answer in ${timeoutMs / 1000}s`), timeoutMs)
    child.on('error', (error) => done(error.message))
    child.on('close', (code) => {
      const error = stderr
        .split('\n')
        .find((line) => /Error\b/u.test(line))
        ?.trim()
      done(`the MCP bridge exited (${code})${error ? `: ${error}` : ''}`)
    })
    child.stderr.on('data', (chunk) => (stderr = `${stderr}${chunk}`.slice(0, 4000)))
    createInterface({ input: child.stdout }).once('line', (line) => {
      let reply
      try {
        reply = JSON.parse(line)
      } catch {}
      done(reply?.result ? undefined : (reply?.error?.message ?? 'no tool list'))
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`)
  })
}

/** The innermost cause in the `error` field of an ERROR line of OpenCode's log. */
function openCodeLoggedCause(line) {
  const start = line.indexOf(' error="')
  if (start < 0 || !/^timestamp=\S+ level=ERROR /u.test(line)) return
  const rest = line.slice(start + ' error="'.length)
  // The quotes inside are escaped, so the first bare one ends the field.
  const end = rest.search(/(?<!\\)"(?: |$)/u)
  if (end < 0) return
  const field = rest.slice(0, end)
  // Each wrapping error adds a "(cause: …)". Only a named error on one line that ends the field
  // is taken, so that nothing else of an unexpected shape comes along.
  const at = field.lastIndexOf('(cause: ')
  const tail = field.slice(at + '(cause: '.length)
  if (at < 0 || tail.length > 1000 || tail.includes('\\n')) return

  const named = /^(\w*Error: .+?)[)\]]+$/u.exec(tail)?.[1]
  // Masked before the cut, which could leave the start of a key.
  return named && redactKeys(named.replace(/\\(["\\])/gu, '$1')).slice(0, 300)
}

export function runShim({
  provider,
  input = process.stdin,
  output = process.stdout,
  runtimeEnv = process.env,
  spawnAgent = (command, env, handoff, cwd) => {
    const launch = cmdShell(command[0], command.slice(1))

    return spawn(launch.file, launch.args, {
      cwd,
      env,
      stdio: [
        'pipe',
        'pipe',
        provider === 'opencode' ? 'pipe' : 'inherit',
        ...(handoff ? ['pipe'] : []),
      ],
      shell: launch.shell,
      windowsHide: true,
    })
  },
  platform = process.platform,
  onExit = (code) => process.exit(code),
  // How long a prompt's answer gets to close its turn upstream before the
  // turn the agent started next is released.
  settleMs = 1000,
  // How often an open turn checks whether its provider refused it (spec.refusal), once
  // the agent has sent nothing for the session for `refusalQuietMs`.
  refusalPollMs = 1500,
  refusalQuietMs = 15_000,
  // How long an MCP server has to answer before a `probeMcp` agent's session opens without it:
  // the agent's own limit, so none it would have connected is left out.
  mcpSilentMs = 30_000,
  readOpenCodeRefusal = openCodeRefusal,
  // OpenCode's merged config for a session's directory (spec.prepare).
  readOpenCodeConfig = openCodeConfig,
  // OpenCode's event stream, for the retries and errors of a turn's model requests.
  watchOpenCodeEvents = openCodeEvents,
  // How long a prompt waits for its session's MCP servers (spec.mcpReady).
  mcpReadyMs = 20_000,
  // Where a turn the agent has gone quiet in is described, and after how long (#4521).
  log = (line) => process.stderr.write(`acp-shim: ${line}\n`),
  stallLogMs = 300_000,
  stallCheckMs = 60_000,
  listProcesses,
  // Which installed build the agent's executable is (spec.cachedInitialize).
  agentBuild = openCodeBuild,
}) {
  const spec = PROVIDERS[provider]
  if (!spec) throw new Error(`Unknown ACP provider: ${String(provider)}`)
  // Each session's randomized `nuphos-*` names, so a later open keeps an earlier one's:
  // the map from a session id to that session's alias map. Cleared when the agent
  // process restarts, and a failed open commits nothing.
  const mcpAliases = new Map()
  const initializeCache =
    spec.cachedInitialize && platform !== 'win32'
      ? openCodeInitializeCache(
          runtimeEnv.NUPHOS_AGENT_HOME || runtimeEnv.HOME || homedir(),
          agentBuild(runtimeEnv.NUPHOS_AGENT_EXECUTABLE || spec.command[0], runtimeEnv),
        )
      : undefined
  const write = (message) => output.write(`${JSON.stringify(message)}\n`)
  // The instructions an agent without a system prompt slot was given, by session, and the
  // context size it last reported: a sharp drop is a compaction, which may have summarized
  // the block away, so it leads the next prompt again.
  const pendingInstructions = new Map()
  const givenInstructions = new Map()
  const contextUsed = new Map()
  // What the session's latest prompt started from: the instructions it led with, if any, and
  // the context size before it.
  const promptStart = new Map()
  // session/prompt ids in flight, by session, and the sessions running a turn the
  // agent started on its own.
  const prompts = new Map()
  // Per-session steering state (`spec.promptSteering`): client id, live agent id,
  // accrued usage, at most one unacknowledged handoff, and queued concurrent steers.
  const turns = new Map()
  // Superseded agent ids whose turn already settled (e.g. out-of-order cancel).
  const superseded = new Set()
  const autonomous = new Set()
  // Sessions being loaded or resumed: the history the agent replays is not a turn.
  const opening = new Set()
  // A prompt's turn can end before its answer reaches the client, and a wakeup can
  // start in between; until the answer, the session's later updates wait here.
  const held = new Map()
  // The names given to `autonomousTurns` prompts, and whose each one is, until
  // its turn ends.
  const promptIds = new Map()
  const release = (sessionId) => {
    const later = held.get(sessionId)
    held.delete(sessionId)
    for (const update of later ?? []) fromAgent(update)
  }
  const queued = new Map()
  // Grok's background commands, by task: shown as the running terminal of the
  // tool that started them until the task itself reports how it ended.
  const tasks = new Map()
  const internal = new Map()
  const transforms = new Map()
  // Why each prompt's provider refused it; the agent's answer to the cancel closes them.
  const refused = new Map()
  // Refused prompts still to be taken out of the agent's history once it answers the cancel.
  const forgetting = new Set()
  // Prompts OpenCode failed, taken out of its history only once another prompt carries all of
  // one: nothing else brings it back, and the history or updates ahead of it are sent once.
  const failedPrompts = new Map()
  // When the agent last sent anything for each session.
  const heard = new Map()
  const activityVersion = new Map()
  const sessionDirectories = new Map()
  // Each session's model, as its settings last reported it.
  const models = new Map()
  // The chosen model of each session resumed on another one because it was not offered. Until
  // the agent takes a model, by a pick or once it lists this one, it stays the reported choice,
  // so the agent's default is never recorded over it.
  const heldModels = new Map()
  // An empty list says nothing: the agent may still be loading it.
  const modelGone = (held) => !!held?.listed
  // What the session reports for what the agent says. Give it only the agent's own options.
  const heldView = (sessionId, configOptions) => {
    const held = heldModels.get(sessionId)
    const model = configOptions?.find(isModel)
    if (!held || !model) return configOptions
    if (model.currentValue === held.value) {
      heldModels.delete(sessionId)
      return configOptions
    }
    held.configId = model.id
    held.listed ||= !!model.options?.length
    const missing = model.options?.some((choice) => choice.value === held.value)
      ? []
      : [{ value: held.value, name: held.value }]
    return configOptions.map((option) =>
      option === model
        ? { ...option, currentValue: held.value, options: [...(option.options ?? []), ...missing] }
        : option,
    )
  }
  // A pick the agent takes replaces the held choice. A refused one leaves it held.
  const releaseModel = (sessionId, { configId }, reply) => {
    const held = heldModels.get(sessionId)
    const id = reply.result?.configOptions?.find(isModel)?.id ?? 'model'
    if (held && !reply.error && configId === id) heldModels.delete(sessionId)
  }
  const rememberModel = (sessionId, configOptions) => {
    const model = currentModel(configOptions)
    if (sessionId && model) models.set(sessionId, model)
  }
  // Where each session's open prompt spent its time (turnTiming), and OpenCode's event
  // streams, by directory, that report its model requests' retries and errors.
  const timings = new Map()
  const eventStreams = new Map()
  // OpenCode's ACP layer drops a permission request from a subagent's session, which then
  // waits for good, so the shim asks for it under the session that started the subagent.
  const subagentAsks = new Map()
  // OpenCode's request for an MCP tool names the call but not its arguments, which the person
  // answering needs. Unread, none are sent: `{}` would replace the ones the call's update shows.
  const hasArguments = (toolCall) => Object.keys(toolCall.rawInput ?? {}).length > 0
  const withArguments = async (endpoint, directory, sessionId, toolCall) => {
    if (hasArguments(toolCall)) return toolCall
    const { rawInput: _, ...rest } = toolCall
    const input = await openCodeToolInput(endpoint, sessionId, toolCall.toolCallId, directory)
    return input ? { ...rest, rawInput: input } : rest
  }
  // The ACP session a subagent's session works for, or the session itself if it is one.
  const rootSession = async (endpoint, directory, sessionId) => {
    while (sessionId && !sessionDirectories.has(sessionId))
      sessionId = await openCodeParent(endpoint, sessionId, directory)
    return sessionId
  }
  // OpenCode's ACP says nothing about a subagent's work, so a long one looks like a hung turn
  // and the runtime ends it. Its output is reported as progress of the call still open.
  const subagentReported = new Map()
  const reportSubagentActivity = async (endpoint, directory, childId) => {
    if (!childId || sessionDirectories.has(childId)) return
    if (Date.now() - subagentReported.get(childId) < SUBAGENT_REPORT_MS) return
    subagentReported.set(childId, Date.now())
    const sessionId = await rootSession(endpoint, directory, childId)
    if (!timings.has(sessionId)) return
    const call = [...tools].findLast(([, tool]) => tool.session === sessionId)
    if (!call) return
    heard.set(sessionId, Date.now())
    write(toolUpdate(sessionId, call[0], 'in_progress'))
  }
  const askForSubagent = async (endpoint, directory, asked) => {
    const sessionId = await rootSession(endpoint, directory, asked.sessionID)
    // OpenCode asks for its ACP sessions itself.
    if (!sessionId || sessionId === asked.sessionID) return
    const id = `nuphos-shim-${String(++nextId)}`
    subagentAsks.set(id, { endpoint, directory, permissionId: asked.id })
    const toolCall = await withArguments(endpoint, directory, asked.sessionID, {
      toolCallId: asked.tool?.callID ?? asked.id,
      title: asked.metadata?.command ?? asked.permission,
      status: 'pending',
      rawInput: asked.metadata,
    })
    write({
      jsonrpc: '2.0',
      id,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall,
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
        ],
      },
    })
  }
  const answerSubagent = ({ endpoint, directory, permissionId }, optionId) =>
    openCodePermissionReply(
      endpoint,
      permissionId,
      optionId === 'once' || optionId === 'always' ? optionId : 'reject',
      directory,
    ).catch((error) => log(`subagent permission reply failed: ${error.message}`))
  const followEvents = (sessionId) => {
    const directory = sessionDirectories.get(sessionId)
    if (!agentEndpoint || !directory || eventStreams.has(directory)) return
    // A stream that ends or never connects is dropped, so the directory's next prompt follows
    // it again.
    const follower = {}
    const endpoint = agentEndpoint
    follower.stop = watchOpenCodeEvents(
      endpoint,
      directory,
      (event) => {
        if (event?.type === 'permission.asked')
          return void askForSubagent(endpoint, directory, event.properties)
        if (event?.type === 'message.part.delta' || event?.type === 'message.part.updated')
          void reportSubagentActivity(
            endpoint,
            directory,
            event.properties?.sessionID ?? event.properties?.part?.sessionID,
          )
        for (const [session, timing] of timings) {
          const seen = openCodeTurnEvent(event, session)
          if (!seen) continue
          // OpenCode numbers attempts per model request and announces each retry once, so a
          // turn's retries are the announcements, not the highest attempt.
          if (seen.retry) {
            timing.retries = (timing.retries ?? 0) + 1
            if (seen.retry.message) timing.retryMessage = seen.retry.message
          }
          if (seen.error) timing.error = seen.error
          // No provider message in this log: the turn timing carries it to the backend.
          const line = JSON.stringify({ session, model: timing.model, ...seen }, (key, value) =>
            key === 'message' ? undefined : value,
          )
          log(`model request ${seen.retry ? 'retry' : 'error'}: ${line}`)
        }
      },
      () => {
        follower.ended = true
        if (eventStreams.get(directory) === follower) eventStreams.delete(directory)
      },
    )
    if (!follower.ended) eventStreams.set(directory, follower)
  }
  // Prompts held, by session, while the agent connects the session's MCP servers.
  const mcpWaiting = new Map()
  const mcpWait = (sessionId) => {
    if (mcpWaiting.has(sessionId)) return
    const timer = setTimeout(() => mcpRelease(sessionId), mcpReadyMs)
    timer.unref?.()
    mcpWaiting.set(sessionId, { prompts: [], timer })
  }
  const mcpRelease = (sessionId) => {
    const waiting = mcpWaiting.get(sessionId)
    if (!waiting) return
    clearTimeout(waiting.timer)
    mcpWaiting.delete(sessionId)
    for (const prompt of waiting.prompts)
      handle(prompt).catch((error) =>
        write({ jsonrpc: '2.0', id: prompt.id, error: { code: -32603, message: error.message } }),
      )
  }
  // The last frames each way and the open tool calls, structure only, for a turn that stalls.
  const frames = []
  const tools = new Map()
  const stalled = new Set()
  const trace = (from, message) => {
    const update = message.params?.update
    frames.push({
      at: Date.now(),
      from,
      method: message.method ?? 'response',
      kind: update?.sessionUpdate,
      toolCallId: update?.toolCallId,
      status: update?.status,
    })
    if (frames.length > 20) frames.shift()
  }
  let initialize
  let agent
  let agentEnvironment
  let agentEndpoint
  let toolSchemas
  let pendingInitialize
  let restarting
  // The session home the agent was last started in; null until a session binds it.
  let boundHome = null
  let nextId = 0
  // A warm agent's channel for the session's env (agent-adopt.mjs), until a session takes it.
  let handoff
  // Where the agent starts, when that is not the folder this process started in.
  let folder
  // The throwaway session that warms it: true until the agent names it. Its updates are dropped.
  let warmSession
  let warming

  // The last error OpenCode logged. OpenCode 1.x answers a failed session call with only
  // "OpenCode service failure", and the cause is in its log.
  let logged
  const readAgentLog = (child) =>
    createInterface({ input: child.stderr }).on('line', (line) => {
      if (!/^timestamp=\S+ level=/u.test(line)) {
        // Only known causes are reported when it exits while starting.
        if (line.includes('database is locked')) child.cause = 'database is locked'
        return void process.stderr.write(`${line}\n`)
      }
      // It prints its whole log for this; only the extracted cause is passed on.
      const cause = openCodeLoggedCause(line)
      if (!cause) return
      // Only the error's name in the log; the reply carries the cause.
      log(`OpenCode error: ${cause.split(':', 1)[0]}`)
      logged = { cause, at: Date.now() }
    })
  const start = async (env, failedStarts = 0) => {
    const previous = agent

    agent = undefined
    previous?.kill('SIGTERM')
    // A new process knows no session's servers: every session opens again, and the
    // alias maps it had answer nothing until then.
    mcpAliases.clear()
    for (const { stop } of eventStreams.values()) stop()
    eventStreams.clear()
    let endpoint
    if (provider === 'opencode' && !failedStarts) {
      try {
        endpoint = await openCodeEndpoint()
      } catch {
        // A missing status endpoint must not prevent an otherwise normal turn.
      }
    }
    const originalEnv = env

    if (endpoint) env = { ...env, OPENCODE_SERVER_PASSWORD: endpoint.password }
    // A computer running the agent locally names its own CLI, which may be off PATH.
    const [command, ...args] = typeof spec.command === 'function' ? spec.command(env) : spec.command
    toolSchemas = spec.toolSchemas?.(env)
    // An adapter runs the CLI itself, named to it in its home's environment.
    const executable = spec.adapter ? command : env.NUPHOS_AGENT_EXECUTABLE || command
    // Only the agent OpenAB starts ahead of a session, before anyone initialized it.
    const warm =
      spec.warm && !initialize && runtimeEnv.NUPHOS_PREWARM === '1' && platform !== 'win32'
    const child = spawnAgent(
      endpoint
        ? [executable, ...args, '--hostname', '127.0.0.1', '--port', String(endpoint.port)]
        : [executable, ...args],
      warm
        ? {
            ...env,
            NODE_OPTIONS: [env.NODE_OPTIONS, `--import ${ADOPT_PRELOAD}`].filter(Boolean).join(' '),
            NUPHOS_ADOPT_FD: '3',
          }
        : (spec.childEnv?.(env) ?? env),
      warm,
      folder,
    )
    if (child.stderr) readAgentLog(child)
    handoff = warm ? child.stdio[3] : undefined
    agent = child
    agentEnvironment = env
    agentEndpoint = endpoint
    // The agent is the session: when it ends, so does this process.
    let initialized = false
    child.on('exit', (code, signal) => {
      if (agent !== child) return
      // The first retry drops the endpoint flags, which OpenCode 2.x refuses. The second is for
      // starts that ran the database's migrations at the same time: all but one exit (#8353).
      if (provider === 'opencode' && !initialized && failedStarts < 2 && !input.readableEnded) {
        const retry = pendingInitialize

        restarting = start(originalEnv, failedStarts + 1).then(() => {
          if (retry && pendingInitialize === retry) send(retry)
        })
        void restarting.catch(() => onExit(code ?? 1))
        return
      }
      spec.unsent?.().forEach(fromAgent)
      // After the lines its stderr still holds. Exiting drops what the output pipe has not taken
      // yet, and a request that waited on the initialize is answered once its promise settles.
      if (!signal)
        return void setImmediate(() => {
          // Nothing else answers the initialize of an agent that never started. A client that
          // closed its input is stopping the agent and waits for nothing.
          if (pendingInitialize && !input.readableEnded)
            forward({
              jsonrpc: '2.0',
              id: pendingInitialize.id,
              error: {
                code: -32603,
                message: `Internal error: ${spec.name} exited while starting${child.cause ? `: ${child.cause}` : ''}`,
              },
            })
          setImmediate(() => output.write('', () => onExit(code ?? 1)))
        })
      // Killed (the memory limit, most often): the turns in flight fail with the reason,
      // as Claude Code's and Codex's do, before the output closes.
      const reason = nuphosProcessDeathMessage(spec.name, `process terminated by signal ${signal}`)
      for (const [id, sessionId] of prompts) {
        const replyId = turns.get(sessionId)?.clientId ?? id
        write({
          jsonrpc: '2.0',
          id: replyId,
          error: { code: -32603, message: `Internal error: ${reason}` },
        })
      }
      for (const turn of turns.values()) {
        if (turn.pending)
          write({
            jsonrpc: '2.0',
            id: turn.pending.steerId,
            error: { code: -32603, message: `Internal error: ${reason}` },
          })
        for (const { steerId } of turn.queuedSteers)
          write({
            jsonrpc: '2.0',
            id: steerId,
            error: { code: -32603, message: `Internal error: ${reason}` },
          })
      }
      turns.clear()
      superseded.clear()
      output.write('', () => onExit(1))
    })
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (agent !== child) return
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return output.write(`${line}\n`)
      }
      ungroup(message.result?.configOptions)
      ungroup(message.params?.update?.configOptions)
      // The session the frame belongs to, with its own alias map: a response belongs to
      // the prompt it answers, and a message without one recognizes no session's aliases.
      const offersSession = {
        id: message.method === undefined ? prompts.get(message.id) : message.params?.sessionId,
        aliases: undefined,
      }
      offersSession.aliases = mcpAliases.get(offersSession.id) ?? new Map()
      const messages = spec.offers?.(message, fromAgent, offersSession) ?? [message]
      if (pendingInitialize && message.id === pendingInitialize.id && !message.method) {
        initialized = true
        if (message.result) initializeCache?.write(pendingInitialize.params, message.result)
        pendingInitialize = undefined
      }
      messages.forEach(fromAgent)
    })
  }
  const forward = (message) => {
    const isResponse = message.id !== undefined && message.method === undefined
    if (isResponse && internal.has(message.id)) {
      const settle = internal.get(message.id)
      internal.delete(message.id)
      return settle(message)
    }
    if (isResponse && transforms.has(message.id)) {
      const transform = transforms.get(message.id)
      transforms.delete(message.id)
      return void transform(message).then(write, (error) =>
        write({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32603, message: error.message },
        }),
      )
    }
    write(message)
  }
  const prompting = (sessionId) => [...prompts.values()].includes(sessionId)
  // A computer's Hermes remembers a failed install of its provider's package until its background
  // daemon stops. Stopping it kills what its tools left running, which also keeps it alive after
  // the agent ends, so the conversation's profile notes that a tool has run, and so does the shim
  // in case that cannot be written.
  let ranTool = false
  const recoversHermes = provider === 'hermes' && Boolean(runtimeEnv.NUPHOS_AGENT_HOME)
  const ranToolNote = () => join(agentEnvironment.HERMES_HOME, 'nuphos-ran-tool')
  const stoppedFor = new Set()
  const stopHermesDaemon = () =>
    new Promise((resolve) => {
      const executable = agentEnvironment.NUPHOS_AGENT_EXECUTABLE || spec.command[0]
      const child = spawnAgent([executable, 'gateway', 'stop'], agentEnvironment)
      const timer = setTimeout(() => child.kill(), 30_000)
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      child.once('error', done).once('exit', done)
      child.stdin.on('error', () => {}).end()
      child.stdout.resume()
    })
  const dispatchSteer = (sessionId, turn) => {
    const next = turn.queuedSteers.shift()
    if (!next) return
    const nextAgentId = `nuphos-shim-${String(++nextId)}`
    turn.pending = { steerId: next.steerId, nextId: nextAgentId }
    heard.set(sessionId, Date.now())
    send({
      jsonrpc: '2.0',
      id: nextAgentId,
      method: 'session/prompt',
      params: { sessionId, prompt: next.prompt },
    })
  }
  const noteContextSize = (sessionId, used) => {
    if (typeof used !== 'number') return
    const before = contextUsed.get(sessionId)
    contextUsed.set(sessionId, used)
    if (before !== undefined && used < before / 2 && givenInstructions.has(sessionId))
      pendingInstructions.set(sessionId, givenInstructions.get(sessionId))
  }
  const fromAgent = (message) => {
    if (
      message.error?.message?.endsWith('OpenCode service failure') &&
      Date.now() - logged?.at < 5000
    ) {
      message = {
        ...message,
        error: { ...message.error, message: `${message.error.message}: ${logged.cause}` },
      }
      logged = undefined
    }
    const sessionId = message.params?.sessionId
    if (sessionId && (warmSession === true || sessionId === warmSession)) return
    if (sessionId) {
      heard.set(sessionId, Date.now())
      activityVersion.set(sessionId, (activityVersion.get(sessionId) ?? 0) + 1)
    }
    const kind = message.params?.update?.sessionUpdate
    // A replayed call counts too: the daemon that ran it may still be up.
    if (recoversHermes && kind === 'tool_call') {
      ranTool = true
      try {
        writeFileSync(ranToolNote(), '')
      } catch (error) {
        log(`could not note that a Hermes tool ran: ${error.message}`)
      }
    }
    if (kind === 'usage_update') noteContextSize(sessionId, message.params.update.used)
    if (sessionId && spec.mcpReady && message.method === spec.mcpReady) mcpRelease(sessionId)
    if (sessionId && spec.mcpConnecting && message.method === spec.mcpConnecting) {
      if (message.params.connected < message.params.total) mcpWait(sessionId)
    }
    if (message.method && held.has(sessionId)) return void held.get(sessionId).push(message)
    trace('agent', message)
    stalled.delete(sessionId)
    const allow = message.params?.options?.find((option) => option.kind === 'allow_once')
    if (
      message.method === 'session/request_permission' &&
      allow &&
      readsOwnToolSchema(message.params.toolCall, toolSchemas)
    )
      return send({
        jsonrpc: '2.0',
        id: message.id,
        result: { outcome: { outcome: 'selected', optionId: allow.optionId } },
      })
    if (
      message.method === 'session/request_permission' &&
      agentEndpoint &&
      !hasArguments(message.params.toolCall)
    )
      return void withArguments(
        agentEndpoint,
        sessionDirectories.get(sessionId),
        sessionId,
        message.params.toolCall,
      ).then((toolCall) => write({ ...message, params: { ...message.params, toolCall } }))
    if (kind === 'config_option_update') {
      const { update } = message.params
      if (heldModels.has(sessionId))
        update.configOptions = heldView(sessionId, update.configOptions)
      rememberModel(sessionId, update.configOptions)
    }
    const timing = message.method === 'session/update' && timings.get(sessionId)
    if (timing && kind && !SESSION_UPDATES.has(kind)) {
      const now = Date.now()
      const status = message.params.update.status
      if (kind === 'tool_call' && timing.firstToolCallAt === undefined) timing.firstToolCallAt = now
      if (kind === 'agent_message_chunk') timing.said = message.params.update.content?.text
      if (
        (kind === 'tool_call' || kind === 'tool_call_update') &&
        status === 'in_progress' &&
        timing.firstToolRunningAt === undefined
      )
        timing.firstToolRunningAt = now
      if ((status === 'completed' || status === 'failed') && timing.firstToolResultAt === undefined)
        timing.firstToolResultAt = now
      if (timing.firstEventAt === undefined) {
        timing.firstEventAt = now
        timing.firstEventKind = kind
        write(turnTiming(sessionId, 'first', timing, now))
      }
    }
    if (message.method === undefined && superseded.delete(message.id)) return
    if (message.method === undefined && turns.size > 0) {
      for (const [turnSession, turn] of turns) {
        if (turn.pending?.nextId === message.id) {
          const { steerId } = turn.pending
          turn.pending = null
          if (message.error) {
            write({ jsonrpc: '2.0', id: steerId, error: message.error })
            dispatchSteer(turnSession, turn)
            return
          }
          // Out-of-order completion (e.g. cancel answered nextId before agentId):
          // ack the steer, drop the old id's eventual reply, and settle the turn below.
          write({ jsonrpc: '2.0', id: steerId, result: { outcome: 'injected' } })
          superseded.add(turn.agentId)
          prompts.delete(turn.agentId)
          prompts.set(message.id, turnSession)
          turn.agentId = message.id
          break
        }
        if (turn.agentId === message.id && turn.pending) {
          const { steerId, nextId: nextAgentId } = turn.pending
          turn.pending = null
          prompts.delete(message.id)
          prompts.set(nextAgentId, turnSession)
          turn.agentId = nextAgentId
          if (message.result?.usage) turn.usage = mergeUsage(turn.usage, message.result.usage)
          write({ jsonrpc: '2.0', id: steerId, result: { outcome: 'injected' } })
          dispatchSteer(turnSession, turn)
          return
        }
      }
    }
    if (message.method === undefined && forgetting.has(message.id)) {
      const promptSession = prompts.get(message.id)
      forgetting.delete(message.id)
      return void forgetPrompt(promptSession, {
        ...promptStart.get(promptSession),
        since: timings.get(promptSession)?.sentAt,
        cancelled: true,
      }).then(() => fromAgent(message))
    }
    if (
      recoversHermes &&
      message.error?.data?.details === 'admitted_turn_failed' &&
      prompts.has(message.id) &&
      !ranTool &&
      !existsSync(ranToolNote()) &&
      !stoppedFor.delete(message.id)
    ) {
      stoppedFor.add(message.id)
      // Answered once it has stopped, so the next turn cannot reach the old one.
      return void stopHermesDaemon().then(() => fromAgent(message))
    }
    if (message.method === undefined && prompts.has(message.id)) {
      const promptSession = prompts.get(message.id)
      prompts.delete(message.id)
      const turn = turns.get(promptSession)
      turns.delete(promptSession)
      const replyId = turn?.clientId ?? message.id
      if (turn)
        for (const waiting of turn.queuedSteers)
          write({
            jsonrpc: '2.0',
            id: waiting.steerId,
            result: { outcome: 'promptRequired', reason: 'noRunningTurn' },
          })
      // Cancelled by this process for its provider's refusal, or a refusal the agent ended as
      // if it had replied.
      const failure =
        refused.get(message.id) ??
        (message.result && spec.turnError?.(agentEnvironment, promptSession))
      refused.delete(message.id)
      const timing = timings.get(promptSession)
      timings.delete(promptSession)
      if (spec.refusal && message.error?.data?.errorName === 'APIError')
        failedPrompts.set(promptSession, {
          ...promptStart.get(promptSession),
          since: timing?.sentAt,
        })
      // Hermes fails a turn with a bare `admitted_turn_failed`; why is the last text it sent. Only
      // the provider's status goes in the error: the rest is reply text, which may hold the answer.
      if (message.error?.data?.details === 'admitted_turn_failed' && timing?.said) {
        const status = /^Provider said: (HTTP \d{3})\b/mu.exec(timing.said)?.[1]
        const at = status ? ` (${status})` : ''
        const details = `Hermes could not finish this turn${at}. Its reply says why.`
        message.error = { ...message.error, data: { details } }
      }
      if (timing) {
        if (failure && !timing.error) timing.error = { message: String(failure) }
        else if (message.error && !timing.error)
          timing.error = { message: String(message.error.message ?? '') }
        write(turnTiming(promptSession, 'end', timing))
      }
      const next = queued.get(promptSession)?.shift()
      if (!next) {
        queued.delete(promptSession)
        // Signal idle before answering the prompt so OpenAB settles out of active
        // atomically when the prompt request resolves.
        if (!prompting(promptSession)) write(sessionState(promptSession, 'idle'))
      }
      const reply =
        turn?.usage && message.result
          ? {
              ...message,
              id: replyId,
              result: {
                ...message.result,
                usage: mergeUsage(turn.usage, message.result.usage),
              },
            }
          : turn && replyId !== message.id
            ? { ...message, id: replyId }
            : message
      // A failed turn answers as Claude Code's does, so every client shows why it failed.
      forward(
        failure
          ? {
              jsonrpc: '2.0',
              id: replyId,
              error: {
                code: -32603,
                message: `Internal error: ${spec.stuck ? '' : 'The model provider refused the request: '}${failure}`,
              },
            }
          : reply,
      )
      if (next) sendPrompt(next)
      const later = held.get(promptSession)
      if (later)
        setTimeout(() => {
          // A newer prompt may have released it already and started its own.
          if (held.get(promptSession) === later) release(promptSession)
        }, settleMs)
      return
    }
    if (kind === 'task_backgrounded') {
      const update = message.params.update
      tasks.set(update.task_id, update.tool_call_id)
      return write(
        toolUpdate(sessionId, update.tool_call_id, 'in_progress', {
          terminal_info: { terminalId: update.task_id, command: update.command },
        }),
      )
    }
    if (kind === 'task_completed') {
      const task = message.params.update.task_snapshot ?? {}
      const toolCallId = tasks.get(task.task_id)
      if (!toolCallId) return forward(message)
      tasks.delete(task.task_id)
      return write(
        toolUpdate(sessionId, toolCallId, task.exit_code === 0 ? 'completed' : 'failed', {
          terminal_info: { terminalId: task.task_id },
          ...(typeof task.output === 'string' ? { terminal_output: task.output } : {}),
          terminal_exit: { exitCode: task.exit_code ?? null, signal: task.signal ?? null },
        }),
      )
    }
    // The tool only started the command; it runs until the task completes.
    const toolCallId = message.params?.update?.toolCallId
    if (
      kind === 'tool_call_update' &&
      message.params.update.status === 'completed' &&
      [...tasks.values()].includes(toolCallId)
    )
      message = {
        ...message,
        params: { ...message.params, update: { ...message.params.update, status: 'in_progress' } },
      }
    const status = message.params?.update?.status
    if (kind === 'tool_call')
      tools.set(toolCallId, {
        kind: message.params.update.kind,
        started: Date.now(),
        session: sessionId,
      })
    if ((status === 'completed' || status === 'failed') && tools.has(toolCallId)) {
      const tool = tools.get(toolCallId)
      tools.delete(toolCallId)
      log(
        `tool_call ${String(toolCallId)} kind=${String(tool.kind)} ${status} after ${String(Date.now() - tool.started)}ms`,
      )
    }
    if (spec.autonomousTurns) {
      if (kind === 'turn_completed' && autonomous.delete(sessionId)) {
        write(message)
        return write(sessionState(sessionId, 'idle'))
      }
      // Only the prompt's own turn: one the agent started itself can end while the
      // prompt waits behind it, and holding then would keep back the whole answer.
      if (kind === 'turn_completed') {
        const promptId = message.params.update.prompt_id
        if (prompts.get(promptIds.get(promptId)) === sessionId) held.set(sessionId, [])
        promptIds.delete(promptId)
      }
      // Output no prompt asked for opens a turn the agent started on its own: a
      // wakeup's reminder, its first thought or text, or a new tool. A tool update
      // alone is a background command reporting, not a turn.
      if (
        TURN_OPENERS.has(kind) &&
        !opening.has(sessionId) &&
        !prompting(sessionId) &&
        !autonomous.has(sessionId)
      ) {
        autonomous.add(sessionId)
        write(sessionState(sessionId, 'active'))
      }
    }
    forward(message)
  }
  const send = (message) => {
    if (message.method === 'initialize') pendingInitialize = message
    agent.stdin.write(`${JSON.stringify(message)}\n`)
  }
  const watchRefusal = (id, sessionId) => {
    heard.set(sessionId, Date.now())
    let checking = false
    const timer = setInterval(async () => {
      if (prompts.get(id) !== sessionId) return clearInterval(timer)
      // A turn the agent is still answering is not refused.
      if (checking || Date.now() - heard.get(sessionId) < refusalQuietMs) return
      checking = true
      const lastHeard = heard.get(sessionId)
      const lastActivity = activityVersion.get(sessionId)
      const checkedAgent = agent
      let why
      try {
        why = await readOpenCodeRefusal(agentEndpoint, sessionId, sessionDirectories.get(sessionId))
      } catch {
        // Whatever cannot be read leaves the turn as it is.
      } finally {
        checking = false
      }
      if (
        !why ||
        prompts.get(id) !== sessionId ||
        agent !== checkedAgent ||
        heard.get(sessionId) !== lastHeard ||
        activityVersion.get(sessionId) !== lastActivity
      )
        return
      clearInterval(timer)
      refused.set(id, why)
      forgetting.add(id)
      send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
    }, refusalPollMs)
    timer.unref?.()
  }
  // Ends a turn its agent would never end (spec.stuck). The agent may still be sending, so
  // unlike a refusal this does not wait for silence.
  const watchStuck = (sessionId) => {
    const turn = turns.get(sessionId)
    const timer = setInterval(() => {
      if (turns.get(sessionId) !== turn) return clearInterval(timer)
      // A message being added to the turn gives the model something new to answer.
      const why = !turn.pending && spec.stuck(agentEnvironment, sessionId)
      if (!why) return
      clearInterval(timer)
      refused.set(turn.agentId, why)
      send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
    }, refusalPollMs)
    timer.unref?.()
  }
  // A request of the shim's own, answered with the agent's whole reply.
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = `nuphos-shim-${String(++nextId)}`
      internal.set(id, resolve)
      send({ jsonrpc: '2.0', id, method, params })
    })
  const request = async (method, params) => {
    const reply = await call(method, params)
    if (reply.error) throw new Error(reply.error.message)
    return reply.result
  }

  // Starts the agent under the runtime's env when a frame needs one and no session has started
  // it yet, as happens after `initialize` was answered from the cache.
  const ensureAgent = async (initializeIt = true) => {
    if (agent) return
    await start(agentEnv(provider, undefined, runtimeEnv))
    if (restarting) await restarting
    if (initializeIt && initialize) await request('initialize', initialize.params)
  }

  // Gives the warm agent the session's env; false when it cannot take it.
  const adopt = async (env) => {
    const channel = handoff
    handoff = undefined
    if (!channel) return false
    await warming
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 5000)
      channel.once('data', () => {
        clearTimeout(timer)
        agentEnvironment = env
        resolve(true)
      })
      channel.on('error', () => {})
      channel.once('close', () => resolve(false))
      channel.write(`${JSON.stringify(env)}\n`)
    })
  }

  const openSession = async (message, settle) => {
    const answer = settle ?? write
    const context = sessionContext(message.params)
    const { [SPAWN_ENV_META]: spawnEnv, ...openMeta } = message.params?._meta ?? {}
    // This process's own, which its credential bridge and skill sync read.
    if (spawnEnv) Object.assign(runtimeEnv, spawnEnv)
    const opened = spec.opened?.(message.params, agentHome(runtimeEnv))
    const env =
      context?.env || spawnEnv || opened
        ? agentEnv(provider, context, runtimeEnv, opened)
        : undefined
    const cwd = message.params?.cwd
    const bound = `${env?.NUPHOS_SESSION_HOME ?? ''}\n${spec.boundTo?.(context?.env, opened, cwd) ?? ''}`
    if (env && (spawnEnv || bound !== boundHome)) {
      // The agent runs under the runtime's own env (a warmed one under the pool's), or
      // the previous actor's when a teammate now acts in the conversation; restart it
      // under this one's before it opens the session. The client already holds the
      // initialize answer.
      boundHome = bound
      const ready = spec.prepare
        ? await spec.prepare(env, {
            runtimeEnv,
            session: context?.env,
            mcpServers: opened.mcpServers,
            cwd,
            readConfig: readOpenCodeConfig,
          })
        : env
      // Cursor trusts only the folder it started in: a warm agent cannot serve another one.
      if (handoff && cwd && cwd !== process.cwd()) folder = cwd
      if (folder || !(await adopt(ready))) {
        await start(ready)
        if (restarting) await restarting
        if (initialize) await request('initialize', initialize.params)
      }
    }
    await ensureAgent()
    await nuphosSyncRuntimeSkills(message.params)
    let meta = openMeta
    let text = typeof context?.systemPrompt === 'string' ? context.systemPrompt : ''
    if (text && spec.instruct) meta = spec.instruct(meta, text)
    const params = {
      ...message.params,
      _meta: meta,
      mcpServers: nuphosBridgeMcpServers(message.params?.mcpServers ?? [], runtimeEnv),
    }
    const problem = await nuphosToolsProblem(params.mcpServers)
    if (problem)
      return answer({
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: -32603,
          message: `The Nuphos tools could not start: ${problem}. If this computer reaches the internet through a proxy or a TLS-inspecting gateway, give the runtime HTTPS_PROXY or NODE_EXTRA_CA_CERTS.`,
        },
      })
    // An agent that has another name for a server gets the list the hook returns.
    params.mcpServers = spec.mcpServers?.(agentEnvironment, params.mcpServers) ?? params.mcpServers
    // An open renames the servers `spec.mcpAliases` matches, under one new suffix;
    // the map stays local until `finishOpen` receives a successful reply, so a failed
    // reopen leaves the session's working map untouched.
    let sessionAliases
    if (spec.mcpAliases) {
      const { renamed, aliases } = assignMcpServerAliases(
        params.mcpServers,
        spec.mcpAliases.matcher,
        spec.mcpAliases.recordAll,
      )
      params.mcpServers = renamed
      sessionAliases = aliases
    }
    const silent = spec.probeMcp ? await silentMcpServers(params.mcpServers, mcpSilentMs) : []
    if (silent.length) {
      params.mcpServers = params.mcpServers.filter((server) => !silent.includes(server))
      text = mcpServerNotice(
        text,
        silent.map((server) => server.name),
        'it did not answer when the session opened. OpenCode connects MCP servers before it opens a session, so waiting for it would hold the session up.',
      )
    }
    if (params.sessionId) opening.add(params.sessionId)
    const withdrawMcp = spec.offerMcp?.(agentEnvironment, params.mcpServers)
    const finishOpen = async (reply) => {
      withdrawMcp?.()
      // Opened again without each failed server in turn, which the instructions then name. Every
      // open drops one custom server, so there are at most as many as the session has.
      const dropped = []
      let failed
      while (spec.mcpFailFast && (failed = failedMcpServer(reply.error, params.mcpServers))) {
        params.mcpServers = params.mcpServers.filter((server) => server !== failed)
        dropped.push(failed.name)
        reply = { ...(await call(message.method, params)), id: message.id }
      }
      if (dropped.length)
        text = mcpServerNotice(
          text,
          dropped,
          'it did not connect or list its tools when the session opened. DeepSeek Harness opens no session while one of its MCP servers fails, so the server is left out.',
        )
      opening.delete(params.sessionId)
      // A failed open commits nothing: a session's map from before keeps answering.
      if (reply.error) return reply
      // A loaded or resumed session gets the current instructions too.
      const sessionId = reply.result?.sessionId ?? params.sessionId
      // Replace any map that session had: it opened again, with these servers or none.
      if (spec.mcpAliases && sessionId) {
        mcpAliases.delete(sessionId)
        if (sessionAliases?.size) mcpAliases.set(sessionId, sessionAliases)
      }
      if (sessionId && typeof params.cwd === 'string') sessionDirectories.set(sessionId, params.cwd)
      // A new session's first prompt can come before the agent reports it is connecting.
      if (spec.mcpReady && !params.sessionId && params.mcpServers.length) mcpWait(sessionId)
      // What this open carries replaces what an earlier open of the session left, and the
      // context size starts over: the session may have been reloaded with other instructions.
      if (!spec.instruct) {
        contextUsed.delete(sessionId)
        for (const map of [pendingInstructions, givenInstructions])
          if (text) map.set(sessionId, text)
          else map.delete(sessionId)
      }
      const agentApi = {
        setSessionConfigOption: (options) => request('session/set_config_option', options),
      }
      const folder =
        opened && !opened.ask
          ? await spec.folderDefaults?.(env, {
              providerHome: agentHome(runtimeEnv),
              runtimeEnv,
              cwd,
              readConfig: readOpenCodeConfig,
            })
          : undefined
      // The conversation's own settings win over the folder's. A model that nobody chose and
      // that only came back from the session's own report is not one of them.
      const given = params._meta?.['ai.nuphos/runtimeDefaults']
      const echoed =
        folder?.model && given?.model === spec.unchosenModel(agentHome(runtimeEnv), sessionId)
      const defaults = { ...folder, ...given, ...(echoed && { model: folder.model }) }
      const result = await nuphosApplyRuntimeDefaults(
        agentApi,
        { ...params, sessionId, _meta: { ...params._meta, 'ai.nuphos/runtimeDefaults': defaults } },
        reply.result,
      )
      rememberModel(sessionId, result?.configOptions)
      heldModels.delete(sessionId)
      // A model nobody picked is not held: OpenCode records which one that was.
      const picked =
        given?.model !== spec.unchosenModel?.(agentHome(runtimeEnv), sessionId)
          ? given?.model
          : undefined
      const model = result?.configOptions?.find(isModel)
      if (
        message.method !== 'session/new' &&
        picked &&
        model &&
        model.currentValue !== picked &&
        !model.options?.some((choice) => choice.value === picked)
      )
        heldModels.set(sessionId, { value: picked })
      if (opened && !picked)
        spec.unchosenModel(agentHome(runtimeEnv), sessionId, currentModel(result?.configOptions))
      if (opened)
        folders.set(sessionId, {
          message,
          directory: opened.ask,
          configOptions: result?.configOptions,
          chosen: folders.get(sessionId)?.chosen ?? new Map(),
          prompts: [],
        })
      const configOptions = heldView(sessionId, result?.configOptions)
      return { ...reply, result: configOptions ? { ...result, configOptions } : result }
    }
    if (settle) internal.set(message.id, (reply) => void finishOpen(reply).then(settle))
    else transforms.set(message.id, finishOpen)
    send({ ...message, params })
  }

  // How each session of an agent that reads settings from its folder was opened. `directory` is
  // set while the conversation has not allowed the folder's own settings: prompts wait for a
  // permission card and are never sent on until then, because OpenCode loads the folder's
  // plugins on a prompt even with its project config disabled.
  const folders = new Map()
  const askProjectSettings = (sessionId, session, prompt) => {
    session.prompts.push(prompt)
    if (session.asked) return
    session.asked = `nuphos-shim-${String(++nextId)}`
    write(sessionState(sessionId, 'active'))
    write({
      jsonrpc: '2.0',
      id: session.asked,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: {
          toolCallId: session.asked,
          title: "Use this folder's OpenCode settings",
          kind: 'other',
          rawInput: `This folder has its own OpenCode settings, which can run programs on this computer. Without your approval, OpenCode cannot be used in this folder in this conversation.\n\nFolder: ${session.directory}`,
        },
        options: [
          { optionId: 'once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject', name: 'Deny', kind: 'reject_once' },
        ],
      },
    })
  }
  // Answers the prompts that waited without running them.
  const turnAway = (sessionId, session, stopReason, text) => {
    session.asked = undefined
    for (const prompt of session.prompts.splice(0)) {
      if (text)
        write({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
          },
        })
      write({ jsonrpc: '2.0', id: prompt.id, result: { stopReason } })
    }
    write(sessionState(sessionId, 'idle'))
  }
  // Restarts the agent for what the folder holds now, and opens the session again in it.
  const reopen = async (sessionId, { message, chosen }) => {
    const reply = await new Promise((settle, reject) =>
      openSession(
        {
          ...message,
          id: `nuphos-shim-${String(++nextId)}`,
          method: 'session/resume',
          params: { ...message.params, sessionId },
        },
        settle,
      ).catch(reject),
    )
    if (reply.error) throw new Error(reply.error.message)
    let { configOptions } = reply.result
    // A new process starts from its own defaults, not from what this conversation chose.
    for (const [configId, value] of chosen) {
      ;({ configOptions } = await request('session/set_config_option', {
        sessionId,
        configId,
        value,
      }))
      releaseModel(sessionId, { configId }, { result: { configOptions } })
      configOptions = heldView(sessionId, configOptions)
    }
    rememberModel(sessionId, configOptions)
    // The folder's settings can change what there is to choose from.
    if (configOptions)
      write({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions } },
      })
  }
  const runWaiting = (sessionId, session) => {
    const [first, ...rest] = session.prompts.splice(0)
    if (rest.length) queued.set(sessionId, rest)
    sendPrompt(first)
  }
  const answerProjectSettings = async (sessionId, session, optionId) => {
    session.asked = undefined
    if (optionId !== 'once')
      return turnAway(
        sessionId,
        session,
        'end_turn',
        // Only an automatic turn answers `reject`: nobody could see the card. A person's Deny
        // arrives as a cancelled request.
        optionId === 'reject'
          ? "OpenCode did not run, because this folder's own OpenCode settings were not approved in this automatic turn. To let it run, send a message in this conversation and approve the request."
          : "OpenCode did not run, because this folder's own OpenCode settings were not allowed. Your next message asks again.",
      )
    try {
      spec.allow(agentHome(runtimeEnv), sessionId, session.directory)
      await reopen(sessionId, session)
      runWaiting(sessionId, session)
    } catch (error) {
      folders.set(sessionId, session)
      for (const prompt of session.prompts.splice(0))
        write({ jsonrpc: '2.0', id: prompt.id, error: { code: -32603, message: error.message } })
      write(sessionState(sessionId, 'idle'))
    }
  }

  const handle = async (message) => {
    trace('client', message)
    if (restarting) await restarting
    const asked = message.method === undefined && subagentAsks.get(message.id)
    if (asked) {
      subagentAsks.delete(message.id)
      return void answerSubagent(asked, message.result?.outcome?.optionId)
    }
    if (message.method === undefined)
      for (const [sessionId, session] of folders)
        if (session.asked === message.id)
          return answerProjectSettings(sessionId, session, message.result?.outcome?.optionId)
    // What the agent would do without asking the conversation is answered here instead.
    const refusal = spec.refuse?.(message)
    if (refusal) return void refusal.forEach(write)
    if (message.method === 'initialize') {
      // OpenAB offers to run terminals itself, in the gateway's environment rather
      // than this session's. The agent runs its own commands, as Claude and Codex do.
      const params = message.params ?? {}
      message = {
        ...message,
        params: {
          ...params,
          clientCapabilities: { ...params.clientCapabilities, terminal: false },
        },
      }
      initialize = message
      // The warm agent opens its throwaway session as soon as it is initialized.
      if (handoff)
        transforms.set(message.id, async (reply) => {
          if (reply.error) return reply
          warmSession = true
          warming = request('session/new', { cwd: process.cwd(), mcpServers: [] }).then(
            (result) => (warmSession = result?.sessionId),
            () => (warmSession = undefined),
          )
          return reply
        })
      if (spec.loadAsResume)
        transforms.set(message.id, async (reply) => {
          const capabilities = reply.result?.agentCapabilities
          if (!capabilities) return reply
          return {
            ...reply,
            result: {
              ...reply.result,
              agentCapabilities: { ...capabilities, loadSession: true },
            },
          }
        })
      if (spec.promptSteering) {
        const previous = transforms.get(message.id)
        transforms.set(message.id, async (reply) => {
          const resolved = previous ? await previous(reply) : reply
          if (resolved.error || !resolved.result) return resolved
          return {
            ...resolved,
            result: {
              ...resolved.result,
              _meta: { ...resolved.result._meta, steering: { supported: true } },
            },
          }
        })
      }
      if (!agent) {
        const cached = initializeCache?.read(message.params)
        if (cached) return forward({ jsonrpc: '2.0', id: message.id, result: cached })
        await ensureAgent(false)
      }
    }
    if (spec.loadAsResume && message.method === 'session/load')
      message = { ...message, method: 'session/resume' }
    if (['session/new', 'session/load', 'session/resume'].includes(message.method))
      return openSession(message)
    await ensureAgent()
    const sessionId = message.params?.sessionId
    if (spec.promptSteering && message.method === '_session/steering') {
      const prompt = message.params?.prompt
      if (typeof sessionId !== 'string' || !Array.isArray(prompt) || prompt.length === 0)
        return write({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32602, message: 'Steering requires a session and a non-empty prompt' },
        })
      const turn = turns.get(sessionId)
      if (!turn)
        return write({
          jsonrpc: '2.0',
          id: message.id,
          result: { outcome: 'promptRequired', reason: 'noRunningTurn' },
        })
      turn.queuedSteers.push({ steerId: message.id, prompt })
      if (!turn.pending) dispatchSteer(sessionId, turn)
      return
    }
    if (message.method === 'session/cancel') {
      const waitingToRun = folders.get(sessionId)
      if (waitingToRun?.asked) turnAway(sessionId, waitingToRun, 'cancelled')
      // A stop also ends the prompts and queued steers waiting behind the one it cancels.
      for (const waiting of queued.get(sessionId) ?? [])
        write({ jsonrpc: '2.0', id: waiting.id, result: { stopReason: 'cancelled' } })
      queued.delete(sessionId)
      for (const waiting of mcpWaiting.get(sessionId)?.prompts.splice(0) ?? [])
        write({ jsonrpc: '2.0', id: waiting.id, result: { stopReason: 'cancelled' } })
      const turn = turns.get(sessionId)
      if (turn)
        for (const waiting of turn.queuedSteers.splice(0))
          write({
            jsonrpc: '2.0',
            id: waiting.steerId,
            result: { outcome: 'promptRequired', reason: 'noRunningTurn' },
          })
    }
    if (message.method === 'session/set_config_option' && !transforms.has(message.id))
      transforms.set(message.id, async (reply) => {
        const session = folders.get(sessionId)
        if (session) {
          session.chosen.set(message.params.configId, message.params.value)
          if (message.params.configId === 'model')
            spec.unchosenModel(agentHome(runtimeEnv), sessionId, null)
          // A model the folder's own settings add is unknown until they are allowed.
          if (reply.error && session.directory)
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: { configOptions: session.configOptions },
            }
        }
        rememberModel(sessionId, reply.result?.configOptions)
        releaseModel(sessionId, message.params, reply)
        const configOptions = heldView(sessionId, reply.result?.configOptions)
        return configOptions ? { ...reply, result: { ...reply.result, configOptions } } : reply
      })
    if (message.method !== 'session/prompt') return send(message)
    let folder = folders.get(sessionId)
    // Settings can be added after the folder was opened: open it again without them, and ask.
    if (
      folder &&
      !folder.directory &&
      !prompting(sessionId) &&
      spec.opened({ ...folder.message.params, sessionId }, agentHome(runtimeEnv)).ask
    ) {
      await reopen(sessionId, folder)
      folder = folders.get(sessionId)
    }
    if (folder?.directory) return askProjectSettings(sessionId, folder, message)
    if (mcpWaiting.has(sessionId)) return void mcpWaiting.get(sessionId).prompts.push(message)
    if (spec.serialPrompts && prompting(sessionId)) {
      if (!queued.has(sessionId)) queued.set(sessionId, [])
      return void queued.get(sessionId).push(message)
    }
    const failed = failedPrompts.get(sessionId)
    // Awaited here, so that a Stop sent meanwhile still follows the prompt.
    const blocks = failed && promptBlocks(message)
    if (failed?.blocks.every((block) => blocks.includes(block)))
      await forgetPrompt(sessionId, failed)
    await sendPrompt(message)
  }
  const promptBlocks = (message) => message.params.prompt.map((block) => JSON.stringify(block))
  const forgetPrompt = async (sessionId, { since, cancelled, text, used }) => {
    const forgotten = await forgetOpenCodePrompt(
      agentEndpoint,
      sessionId,
      sessionDirectories.get(sessionId),
      since,
      cancelled,
    )
    // The history is as it was before the prompt. The empty context a refused turn reports
    // is no compaction, and must not hide the next one.
    if (!forgotten) return
    if (text) pendingInstructions.set(sessionId, text)
    else pendingInstructions.delete(sessionId)
    if (used === undefined) contextUsed.delete(sessionId)
    else contextUsed.set(sessionId, used)
  }
  const sendPrompt = async (message) => {
    const sessionId = message.params.sessionId
    const held = heldModels.get(sessionId)
    // The agent may have the chosen model by now, so ask for it before refusing. Its answer
    // ends the hold only if the session really is on that model.
    if (modelGone(held)) {
      const params = { sessionId, configId: held.configId, value: held.value }
      const reply = await call('session/set_config_option', params)
      const configOptions = heldView(sessionId, reply.result?.configOptions)
      // Back on the chosen model: its other settings are no longer the default model's.
      if (!heldModels.has(sessionId)) {
        rememberModel(sessionId, configOptions)
        write({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions } },
        })
      }
    }
    if (modelGone(heldModels.get(sessionId))) {
      // A folder approval may have left the session active.
      write(sessionState(sessionId, 'idle'))
      write({
        jsonrpc: '2.0',
        id: message.id,
        error: {
          code: -32603,
          message: `The model ${held.value} is not available on this computer, so the message was not sent. Choose another model, or make this one available again and restart the runtime.`,
        },
      })
      // A refused prompt never finishes, so it sends the one queued behind it itself.
      const next = queued.get(sessionId)?.shift()
      return next && sendPrompt(next)
    }
    failedPrompts.delete(sessionId)
    // The client has the last answer by now; holding on would catch this prompt's turn.
    if (!prompting(sessionId)) release(sessionId)
    prompts.set(message.id, sessionId)
    if (spec.promptSteering)
      turns.set(sessionId, {
        clientId: message.id,
        agentId: message.id,
        usage: undefined,
        pending: null,
        queuedSteers: [],
      })
    heard.set(sessionId, Date.now())
    timings.set(sessionId, { sentAt: Date.now(), model: models.get(sessionId) })
    if (spec.refusal) {
      watchRefusal(message.id, sessionId)
      followEvents(sessionId)
    }
    if (spec.stuck) watchStuck(sessionId)
    write(sessionState(sessionId, 'active'))
    const text = pendingInstructions.get(sessionId)
    pendingInstructions.delete(sessionId)
    promptStart.set(sessionId, {
      blocks: promptBlocks(message),
      text,
      used: contextUsed.get(sessionId),
    })
    const params = text
      ? { ...message.params, prompt: [instructionsBlock(text), ...message.params.prompt] }
      : { ...message.params }
    if (spec.autonomousTurns) {
      const promptId = `nuphos-${randomBytes(8).toString('hex')}`
      promptIds.set(promptId, message.id)
      params._meta = { ...params._meta, promptId }
    }
    send({ ...message, params })
  }

  // A prompt the agent has said nothing about for `stallLogMs`: what it was last doing.
  setInterval(() => {
    const now = Date.now()
    for (const sessionId of new Set(prompts.values())) {
      if (stalled.has(sessionId) || now - heard.get(sessionId) < stallLogMs) continue
      stalled.add(sessionId)
      const quiet = {
        quietMs: now - heard.get(sessionId),
        openToolCalls: [...tools].map(([id, tool]) => ({
          id,
          kind: tool.kind,
          ms: now - tool.started,
        })),
        lastFrames: frames.map(({ at, ...frame }) => ({ ...frame, ago: now - at })),
        processes: agent && processTree(agent.pid, listProcesses),
      }
      log(`turn quiet: ${JSON.stringify(quiet)}`)
    }
  }, stallCheckMs).unref?.()

  // Frames are handled in order: a prompt must not overtake the session it belongs to.
  // With `initialize` answered from the cache, the first session starts the agent.
  let queue = initializeCache?.has()
    ? Promise.resolve()
    : start(agentEnv(provider, undefined, runtimeEnv))
  createInterface({ input }).on('line', (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    queue = queue.then(() =>
      handle(message).catch((error) => {
        if (message.id !== undefined)
          write({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: error.message } })
      }),
    )
  })
  input.on('end', () => {
    if (agent) return agent.stdin.end()
    void queue.then(() => (agent ? agent.stdin.end() : onExit(0)))
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runShim({ provider: process.argv[2] })
}
