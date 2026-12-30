import { nuphosSessionHomeEnv } from '../session-home.mjs'

// Applied to thread/start and thread/resume on every ACP new/load/resume.
// Never change process.env: concurrent conversations have different principals.
export function nuphosCodexSessionConfig(config, meta, processEnv = process.env) {
  const context = meta?.['ai.nuphos/codex']
  if (!context) return config
  const allowed = new Set([
    'NUPHOS_TOKEN',
    'NUPHOS_BACKEND_URL',
    'NUPHOS_TEAM_ID',
    'TEAM',
    'NUPHOS_SESSION_ID',
    'NUPHOS_SESSION_ACTOR',
    'NUPHOS_SESSION_HOME_EPOCH',
    'NUPHOS_PLAN_API_BASE',
    'NUPHOS_PLAN_API_TOKEN',
  ])
  const env = Object.fromEntries(
    Object.entries(context.env ?? {}).filter(
      ([key, value]) => allowed.has(key) && typeof value === 'string',
    ),
  )
  // Preserve CLI discovery and the runtime home without inheriting transport
  // keys or unrelated credentials from an adapter process environment.
  const baseline = Object.fromEntries(
    // These budgets come from the managed runtime's [agent.env], never from
    // actor metadata. Codex otherwise drops them with inherit: 'none'.
    // BASH_ENV (and ZDOTDIR for zsh) sources runtime-guard.sh, which refreshes
    // per-turn credentials, and GOFLAGS/MAKEFLAGS keep a build's process tree from
    // adding up to the container limit.
    [
      'PATH',
      'HOME',
      'USER',
      'LANG',
      'LC_ALL',
      'TERM',
      'TMPDIR',
      'TEMP',
      'TMP',
      'GOMEMLIMIT',
      'NODE_OPTIONS',
      'GOFLAGS',
      'MAKEFLAGS',
      'BASH_ENV',
      'ZDOTDIR',
      'OPENAB_CREDENTIALS_DIR',
      // Windows itself needs these: PowerShell will not start without SystemRoot.
      'SystemRoot',
      'SystemDrive',
      'ComSpec',
      'PATHEXT',
    ]
      .filter((key) => typeof processEnv[key] === 'string')
      .map((key) => [key, processEnv[key]]),
  )
  return {
    ...config,
    // Codex's clock.sleep holds a turn open for up to 12 hours and reports nothing while it
    // waits, so the runtime's inactivity limit ends the turn. A Nuphos Trigger or to-do wakes
    // the conversation later instead.
    features: { ...config.features, sleep_tool: false },
    developer_instructions:
      typeof context.developerInstructions === 'string' ? context.developerInstructions : '',
    // Codex sizes the available-skills catalog at 2% of the model's context window by
    // default — 5,440 tokens at 272k — and truncates descriptions to fit, which cuts most
    // of a team's skills in half. Nuphos pays for the catalog on every turn either way, so
    // a session asks for Codex's own ceiling instead; a catalog past it is still shared
    // fairly, and every name and locator is kept. Thread config outranks the account's
    // config.toml, and unlike a baked one it survives the home volume.
    skills: { ...config.skills, max_context_tokens: 10_000, ...hiddenSkills(config, context) },
    shell_environment_policy: {
      inherit: 'none',
      set: { ...baseline, ...env, ...nuphosSessionHomeEnv(env, processEnv) },
    },
    // Codex's Browser plugin drives only the Codex App's own browser (`iab`), which
    // never exists here, so every call fails with "Browser is not available: iab".
    // The account syncs it in when the owner enabled it in the App; Codex lets a
    // per-plugin setting outrank that account state only while `_default` is set,
    // so one is supplied when absent. Nuphos's browser is local_browser.
    plugins: {
      ...config.plugins,
      _default: config.plugins?._default ?? { enabled: true },
      'browser@openai-bundled': { enabled: false },
      'browser@openai-curated-remote': { enabled: false },
    },
    mcp_servers: Object.fromEntries(
      Object.entries(config.mcp_servers ?? {}).map(([name, server]) => [
        name,
        { ...server, tool_timeout_sec: 1800 },
      ]),
    ),
  }
}

// The provider skills the backend names as unselected for this conversation
// (NUPHOS_HIDDEN_SKILLS) are turned off, as the Claude Code session leaves them out.
function hiddenSkills(config, context) {
  const hidden = String(context.env?.NUPHOS_HIDDEN_SKILLS ?? '')
    .split(',')
    .filter(Boolean)
  if (!hidden.length) return {}
  return {
    config: [...(config.skills?.config ?? []), ...hidden.map((name) => ({ name, enabled: false }))],
  }
}

// The session home each thread was last opened with by this adapter process.
const nuphosThreadHomes = new Map()

function nuphosThreadHome(meta, processEnv) {
  const env = meta?.['ai.nuphos/codex']?.env ?? {}
  const { NUPHOS_SESSION_ID, NUPHOS_SESSION_ACTOR, NUPHOS_SESSION_HOME_EPOCH } = env
  return (
    nuphosSessionHomeEnv(
      { NUPHOS_SESSION_ID, NUPHOS_SESSION_ACTOR, NUPHOS_SESSION_HOME_EPOCH },
      processEnv,
    ).HOME ?? ''
  )
}

// App Server ignores a resume's config while a subscription holds the loaded
// thread. When the acting principal's home changed since this process last
// opened the thread, release the subscription first so the idle thread is
// rebuilt with the new config. Any other reload keeps the thread as it is.
export async function nuphosReleaseMovedThread(client, threadId, meta, processEnv = process.env) {
  const home = nuphosThreadHome(meta, processEnv)
  const last = nuphosThreadHomes.get(threadId)
  nuphosThreadHomes.set(threadId, home)
  if (last !== undefined && last !== home)
    await client.threadUnsubscribe({ threadId }).catch(() => {})
}

export function nuphosRememberThreadHome(threadId, meta, processEnv = process.env) {
  nuphosThreadHomes.set(threadId, nuphosThreadHome(meta, processEnv))
}

// Codex follows a change of standing instructions only when the developer makes
// it, so the prompt that carries one injects it as a developer message first.
export async function nuphosInjectInstructions(codexClient, request) {
  const text = request._meta?.['ai.nuphos/instructionsUpdate']
  if (typeof text !== 'string' || !text) return
  await codexClient.sendRequest({
    method: 'thread/inject_items',
    params: {
      threadId: request.sessionId,
      items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }],
    },
  })
}

// Codex merges a session server over a configured one of the same name field by
// field, so no layer may define a name Nuphos gives its own servers.
export async function nuphosRefuseConfiguredServers(codexClient, cwd) {
  const { layers } = await codexClient.configRead({ includeLayers: true, cwd })
  for (const { name: source, config } of layers) {
    const taken = ['nuphos-tools', 'nuphos-credentials'].find((name) =>
      Object.hasOwn(config?.mcp_servers ?? {}, name),
    )
    if (!taken) continue
    const file =
      source.file ??
      (source.dotCodexFolder ? `${source.dotCodexFolder}/config.toml` : `the ${source.type} config`)
    throw new Error(
      `${file} defines mcp_servers.${taken}, a name Nuphos uses. Rename or remove that entry.`,
    )
  }
}
