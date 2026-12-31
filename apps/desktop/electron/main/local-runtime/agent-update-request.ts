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

import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { newerRelease } from '../auto-update.ts'

import { findAgentCli } from './agent-cli-find.ts'
import { olderThan } from './agent-cli-version.ts'
import { npmAged, npmLatest, npmUpdate } from './agent-update-npm.ts'
import { LOCAL_AGENT_NAMES } from './providers.ts'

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
  install: (prefix: string, pkg: string, range?: string) => Promise<void>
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

      // Above what is there: for a bare `<=`, npm can prefer an older release this Node suits
      // better, or one a stricter release-age setting allows.
      await deps.install(prefix, pkg, automatic && `>${before} <=${automatic.upTo}`)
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
    install: async (prefix, pkg, range) => npmUpdate(prefix, pkg, await userEnv(), range),
    restart: (provider) => agents().refresh(true, [provider]),
    changed,
    latest: npmLatest,
    aged: npmAged,
  })
}
