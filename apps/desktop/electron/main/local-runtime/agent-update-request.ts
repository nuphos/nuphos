// Whoever manages this computer updating one agent CLI on it, through the backend: `method:
// 'agentUpdate'` installs that CLI's newest release where npm installed it and restarts only that
// agent and the ones added beside it, so only their Tasks stop. Not `method: 'update'`, which
// restarts this computer into a new Nuphos (app-update-request.ts). The status says the host takes
// it (`agentUpdate`), which CLI is updating, and why updates failed. A CLI npm did not
// install is left to whatever installed it. With automatic updates on, a CLI host does the same
// for every outdated one its status lists, between Tasks, but only up to the newest release that is
// 7 days old: time for a bad one to be pulled.
//
// Runtime imports stay free of Electron so this loads under plain `node --test`.

import { execFile } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { newerRelease } from '../auto-update.ts'

import { findAgentCli } from './agent-cli-find.ts'
import { olderThan } from './agent-cli-version.ts'
import { LOCAL_AGENT_NAMES } from './providers.ts'

const UPDATE_TIMEOUT_MS = 10 * 60_000
const LATEST_TIMEOUT_MS = 10_000
/** How old a release must be before it installs by itself. */
const COOLDOWN_MS = 7 * 24 * 60 * 60_000
/** A package's full registry entry is megabytes: read it a few times a day, not at every check. */
const AGED_CACHE_MS = 6 * 60 * 60_000
const AGED_TIMEOUT_MS = 60_000

/** The CLIs an update can name and the npm package each is. Grok updates itself. */
export const UPDATABLE_AGENTS = {
  'claude-code': '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  opencode: 'opencode-ai',
  pi: '@earendil-works/pi-coding-agent',
} as const

export type UpdatableAgent = keyof typeof UPDATABLE_AGENTS

export type AgentUpdateStatus = {
  updating?: UpdatableAgent
  error?: { provider: UpdatableAgent; message: string }
}

/** The npm prefix the CLI at `file` (its real path) was installed into; null when npm did not install it. */
export function npmPrefix(file: string, pkg: string): string | null {
  const marker = path.join(path.sep, 'lib', 'node_modules', ...pkg.split('/'), path.sep)
  const at = file.indexOf(marker)

  return at > 0 ? file.slice(0, at) : null
}

/**
 * Installs the newest `pkg` into `prefix`, or the newest up to `upTo`, holding the install lock a
 * computer's own install and update hold (box-instabox-client.ts), so the two never install side by
 * side. Names reach the shell as arguments, never as script text.
 */
export function npmUpdate(
  prefix: string,
  pkg: string,
  env: NodeJS.ProcessEnv,
  upTo?: string,
): Promise<void> {
  // A range rather than the exact version, so a stricter release-age setting here still applies.
  const wanted = upTo ? `<=${upTo}` : 'latest'

  const script = [
    'if command -v flock >/dev/null; then exec 9>"$HOME/.nuphos-install.lock" && flock 9; fi',
    // npm in the shell's place, holding the lock: a timeout stops the install and frees it at once.
    'exec npm install -g --prefix "$1" "$2@$3"',
  ].join('\n')

  return new Promise((resolve, reject) => {
    execFile(
      '/bin/sh',
      ['-c', script, 'sh', prefix, pkg, wanted],
      { env, timeout: UPDATE_TIMEOUT_MS },
      (error, _stdout, stderr) => {
        if (!error) return resolve()
        const lines = stderr
          .split('\n')
          .filter((line) => line.trim() && !/^npm error\s*$|complete log of this run/u.test(line))

        reject(new Error(lines.slice(0, 3).join('\n') || error.message))
      },
    )
  })
}

/** The newest release of `pkg` in the npm registry, or null when it cannot be read. */
export async function npmLatest(pkg: string): Promise<string | null> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${pkg}/latest`, {
      signal: AbortSignal.timeout(LATEST_TIMEOUT_MS),
    })
    const body = response.ok ? ((await response.json()) as { version?: unknown }) : {}

    return typeof body.version === 'string' ? body.version : null
  } catch {
    return null
  }
}

type Packument = {
  'dist-tags': { latest: string }
  versions: Record<string, { deprecated?: string }>
  time: Record<string, string>
}

const aged = new Map<string, { at: number; version: string }>()

/**
 * The newest release of `pkg`, no further than `latest`, that was published 7 days ago or more;
 * null when there is none or the registry cannot be read.
 */
export async function npmAged(pkg: string): Promise<string | null> {
  const cached = aged.get(pkg)

  if (cached && Date.now() - cached.at < AGED_CACHE_MS) return cached.version
  try {
    const response = await fetch(`https://registry.npmjs.org/${pkg}`, {
      signal: AbortSignal.timeout(AGED_TIMEOUT_MS),
    })

    if (!response.ok) return null
    const { 'dist-tags': tags, versions, time } = (await response.json()) as Packument
    let newest: string | null = null

    for (const [version, { deprecated }] of Object.entries(versions)) {
      if (deprecated || !/^\d+\.\d+\.\d+$/u.test(version) || newerRelease(version, tags.latest))
        continue
      if (!(Date.parse(time[version] ?? '') <= Date.now() - COOLDOWN_MS)) continue
      if (!newest || newerRelease(version, newest)) newest = version
    }
    if (newest) aged.set(pkg, { at: Date.now(), version: newest })

    return newest
  } catch {
    return null
  }
}

/** Empty when the manifest cannot be read: an automatic update skips that CLI, a manual one takes npm's word. */
function installedVersion(prefix: string, pkg: string): string {
  const manifest = path.join(prefix, 'lib', 'node_modules', ...pkg.split('/'), 'package.json')

  try {
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }

    return typeof version === 'string' ? version : ''
  } catch {
    return ''
  }
}

export type AgentUpdateDeps = {
  /** The real path of the CLI the agent runs now, or null when there is none. */
  locate: (provider: UpdatableAgent) => Promise<string | null>
  install: (prefix: string, pkg: string, upTo?: string) => Promise<void>
  /** Restarts the agent and the ones added beside it on the new CLI. */
  restart: (provider: UpdatableAgent) => Promise<unknown>
  /** The status changed. */
  changed: () => void
  /** The newest release of a package, or null when it cannot be read. */
  latest: (pkg: string) => Promise<string | null>
  /** The newest release old enough to install by itself, or null. */
  aged: (pkg: string) => Promise<string | null>
  /** How often an automatic update looks again for a moment to restart the agent. */
  idleRetryMs?: number
}

export function agentUpdate(deps: AgentUpdateDeps) {
  const state: AgentUpdateStatus = {}
  /** Why each CLI's last update failed, latest last. Only an update of that CLI clears it. */
  const failed = new Map<UpdatableAgent, string>()

  /** The CLIs the computer's status lists, an added agent's too: where a card can show an update. */
  let listed = (): string[] => []

  /**
   * The status has room for one error: it names the latest failed CLI it lists (the backend drops
   * one for any other) and says the others too.
   */
  function failure(): Pick<AgentUpdateStatus, 'error'> {
    const all = [...failed].reverse()

    if (!all[0]) return {}
    const only = all[0][1]
    const cards = listed()
    const [provider] = all.find(([cli]) => cards.includes(cli)) ?? all[0]
    const each = Math.floor(500 / all.length) - 1
    const message =
      all.length === 1
        ? only
        : all.map(([cli, why]) => `${LOCAL_AGENT_NAMES[cli]}: ${why}`.slice(0, each)).join('\n')

    return { error: { provider, message: message.slice(0, 500) } }
  }

  /** Releases an automatic update already went for: one that failed is not retried. */
  const tried = new Set<string>()

  /** What makes an update automatic: how far it goes, and the wait for a moment to restart. */
  type Automatic = { upTo: string; idle: () => Promise<void> }

  function start(provider: UpdatableAgent, automatic?: Automatic): Promise<void> {
    state.updating = provider
    failed.delete(provider)
    deps.changed()

    return run(provider, automatic)
  }

  async function run(provider: UpdatableAgent, automatic?: Automatic): Promise<void> {
    const pkg = UPDATABLE_AGENTS[provider]

    try {
      const file = await deps.locate(provider)
      const prefix = file && npmPrefix(file, pkg)

      if (!prefix)
        throw new Error(
          `${LOCAL_AGENT_NAMES[provider]} here was not installed with npm. Update it where it was installed.`,
        )
      const before = installedVersion(prefix, pkg)

      await deps.install(prefix, pkg, automatic?.upTo)
      await automatic?.idle()
      await deps.restart(provider)
      // npm exits 0 when its settings or registry offer nothing newer than what is there. A CLI
      // already on the release wanted (updated from a terminal, say) is unchanged too.
      if (before && installedVersion(prefix, pkg) === before) {
        const wanted = automatic?.upTo ?? (await deps.latest(pkg))

        if (wanted && olderThan(before, wanted))
          throw new Error(
            `${LOCAL_AGENT_NAMES[provider]} is still ${before}: npm on this computer found nothing newer. Check its npm registry and release-age settings.`,
          )
      }
    } catch (error) {
      failed.set(provider, (error as Error).message)
    } finally {
      delete state.updating
      deps.changed()
    }
  }

  /**
   * Updates, one at a time, each npm-installed CLI behind its newest old enough release while no
   * task runs.
   * A task that starts during an install puts the restart off until it ends.
   */
  async function updateOutdated(busy: () => Promise<boolean>): Promise<void> {
    const idle = async () => {
      while (await busy()) await sleep(deps.idleRetryMs ?? 5_000)
    }

    for (const provider of Object.keys(UPDATABLE_AGENTS) as UpdatableAgent[]) {
      const pkg = UPDATABLE_AGENTS[provider]
      const file = await deps.locate(provider)
      const prefix = file && npmPrefix(file, pkg)
      const upTo = prefix ? await deps.aged(pkg) : null
      const release = `${pkg}@${upTo}`

      if (!prefix || !upTo || tried.has(release) || !listed().includes(provider)) continue
      if (!newerRelease(upTo, installedVersion(prefix, pkg))) continue
      // Asked last, so a task or a manual update that began meanwhile goes first.
      if ((await busy()) || state.updating) return
      tried.add(release)
      await start(provider, { upTo, idle })
    }
  }

  return {
    updateOutdated,
    wrap: <S extends object>(
      status: () => S,
      instances?: (request: unknown) => Promise<unknown>,
    ): [() => S & { agentUpdate: AgentUpdateStatus }, (request: unknown) => Promise<unknown>] => {
      listed = () => {
        const { agents, instances: added } = status() as {
          agents?: object
          instances?: { provider: string }[]
        }

        return [...Object.keys(agents ?? {}), ...(added ?? []).map((agent) => agent.provider)]
      }
      const handle = (request: unknown): Promise<unknown> => {
        const { method, provider } = (request ?? {}) as { method?: unknown; provider?: unknown }

        if (method !== 'agentUpdate')
          return (
            instances?.(request) ?? Promise.reject(new Error('Instance management unavailable'))
          )
        if (typeof provider !== 'string' || !Object.hasOwn(UPDATABLE_AGENTS, provider))
          return Promise.reject(new Error('That agent does not update this way.'))
        if (state.updating)
          return Promise.reject(
            new Error(
              `${LOCAL_AGENT_NAMES[state.updating]} is updating. Try again when it is done.`,
            ),
          )
        void start(provider as UpdatableAgent)

        return Promise.resolve({})
      }

      return [() => ({ ...status(), agentUpdate: { ...state, ...failure() } }), handle]
    },
  }
}

/** Updates where the agent finds its CLI, in the agent's own environment. */
export function npmAgentUpdate(
  userEnv: () => Promise<NodeJS.ProcessEnv>,
  agents: () => { refresh: (restart: boolean, providers: UpdatableAgent[]) => Promise<unknown> },
  changed: () => void,
) {
  return agentUpdate({
    locate: async (provider) => {
      const file = findAgentCli(provider, await userEnv())

      return file && realpathSync(file)
    },
    install: async (prefix, pkg, upTo) => npmUpdate(prefix, pkg, await userEnv(), upTo),
    restart: (provider) => agents().refresh(true, [provider]),
    changed,
    latest: npmLatest,
    aged: npmAged,
  })
}
