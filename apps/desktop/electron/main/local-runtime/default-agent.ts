import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { installAgentCli } from './agent-cli-install.ts'
import {
  ANTIGRAVITY_SIGN_OUT,
  credentialsLeft,
  deleteDefaultCredentials,
} from './agent-credentials.ts'
import { deleteDefaultLogin } from './agent-home.ts'
import { prepareHomeFor, userDir } from './controller-types.ts'
import { agentHomeName } from './providers.ts'
import { writeVaultRef } from './vault-token.ts'

import type { LocalAgentProvider } from './agent-cli.ts'
import type { Agent, LocalRuntimeControllerDeps } from './controller-types.ts'

/** Checks the computer's own agent of a provider again; `restart` also restarts it. */
export type RefreshDefault = (
  provider: LocalAgentProvider,
  restart: boolean,
  signedIn?: boolean,
) => Promise<unknown>
/** Runs `work` with the computer's own agent of a provider stopped; the next refresh starts it. */
export type PauseDefault = <T>(
  provider: LocalAgentProvider,
  work: () => Promise<T>,
) => Promise<T | undefined>
export type DefaultAgentControl = {
  refreshDefault?: RefreshDefault
  pauseDefault?: PauseDefault
  /** The computer's own agents, whose missing CLI a request may install, and what to call when
   *  that changes their status. */
  agents?: Record<LocalAgentProvider, Agent>
  changed?: () => void
}

/** A default agent whose login Nuphos may delete: never Antigravity's shared OS sign-in. */
function deletableProvider(provider: unknown): LocalAgentProvider {
  if (!LOCAL_AGENT_PROVIDERS.includes(provider as LocalAgentProvider))
    throw new Error('Invalid runtime provider')
  if (provider === 'antigravity') throw new Error(ANTIGRAVITY_SIGN_OUT)

  return provider as LocalAgentProvider
}

/**
 * Signs a Box's default agent out for good: deletes its login, then restarts it signed
 * out, which keeps it unlisted, also after a restart. A person's computer never does:
 * there these logins are that person's own CLI logins.
 */
export async function removeDefaultAgent(
  deps: LocalRuntimeControllerDeps,
  userId: string,
  provider: unknown,
  refresh: RefreshDefault | undefined,
): Promise<unknown> {
  if (!deps.ownsMachine || !refresh)
    throw new Error('Only a computer from Nuphos removes its default runtimes')
  const agent = deletableProvider(provider)

  deleteDefaultLogin(agent, userDir(deps.dataDir(), userId), await deps.userEnv())
  if (agent === 'claude-code') writeVaultRef(userDir(deps.dataDir(), userId), null)
  await refresh(agent, true)

  return {}
}

/**
 * Signs a Box's default agent out but keeps it: stops it, deletes every credential it holds,
 * then starts it again signed out. Its settings, sessions and workspace stay. As with removal,
 * a person's computer never does: these are that person's own CLI logins.
 */
async function resetDefaultAgent(
  deps: LocalRuntimeControllerDeps,
  userId: string,
  provider: unknown,
  refresh: RefreshDefault | undefined,
  pause: PauseDefault | undefined,
): Promise<unknown> {
  if (!deps.ownsMachine || !refresh || !pause)
    throw new Error('Only a computer from Nuphos resets its default runtimes')
  const agent = deletableProvider(provider)
  const env = await deps.userEnv()

  const home =
    prepareHomeFor(deps, agent, userId, env) ??
    userDir(deps.dataDir(), userId, agentHomeName(agent))

  const left = await pause(agent, async () => {
    deleteDefaultCredentials(agent, home, env)

    return credentialsLeft(agent, home, deps)
  })

  await refresh(agent, false)
  if (left) throw left

  return {}
}

/** Checks the computer's own agent again once its sign-in finished, so it is listed signed
 *  in now rather than at the next check. */
async function commitDefaultAgent(provider: unknown, refresh: RefreshDefault | undefined) {
  if (!LOCAL_AGENT_PROVIDERS.includes(provider as LocalAgentProvider))
    throw new Error('Invalid runtime provider')
  await refresh?.(provider as LocalAgentProvider, false, true)

  return {}
}

/**
 * Installs the computer's own agent's missing CLI as its vendor documents, once more after a
 * failure, as adding an agent does (#3274). This answers at once; the agent's status says it is
 * installing, or why that failed, and a check afterwards starts it.
 */
async function installDefaultAgent(
  deps: LocalRuntimeControllerDeps,
  provider: unknown,
  { agents, refreshDefault, changed }: DefaultAgentControl,
): Promise<unknown> {
  if (!LOCAL_AGENT_PROVIDERS.includes(provider as LocalAgentProvider))
    throw new Error('Invalid runtime provider')
  if (!agents || !refreshDefault || !changed) throw new Error('Unsupported instance method')
  const name = provider as LocalAgentProvider
  const agent = agents[name]

  if (agent.install?.installing) return {}
  if (agent.cli?.installed) return refreshDefault(name, false).then(() => ({}))
  const install = deps.installCli ?? installAgentCli
  const env = await deps.userEnv()

  agent.install = { installing: true }
  changed()
  void install(name, env)
    .catch(() => install(name, env))
    .then(
      () => {
        agent.install = undefined
      },
      (error: Error) => {
        agent.install = { error: error.message.slice(0, 500) }
      },
    )
    .finally(() => {
      changed()
      void refreshDefault(name, false)
    })

  return {}
}

/** A request about the computer's own agent of a provider, which names it by its provider. */
export function defaultAgentRequest(
  deps: LocalRuntimeControllerDeps,
  userId: string,
  method: 'remove' | 'commit' | 'reset' | 'install',
  provider: unknown,
  control: DefaultAgentControl,
): Promise<unknown> {
  const { refreshDefault, pauseDefault } = control

  if (method === 'install') return installDefaultAgent(deps, provider, control)
  if (method === 'reset')
    return resetDefaultAgent(deps, userId, provider, refreshDefault, pauseDefault)

  return method === 'remove'
    ? removeDefaultAgent(deps, userId, provider, refreshDefault)
    : commitDefaultAgent(provider, refreshDefault)
}
