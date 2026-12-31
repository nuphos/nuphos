// The one custom agent of this computer: a program the owner chose that speaks ACP. Nuphos runs
// it as given and signs nothing in for it. It is saved in a file only the owner can read, beside
// custom-providers.json and never in the agent's own home; nothing of it comes from the team.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { executable } from './agent-cli-apps.ts'

import type { LocalRuntimeControllerDeps, RuntimeProcess } from './controller-types.ts'

/** `command` is an absolute path, so what runs is never decided by a PATH lookup. */
export type CustomAgent = { command: string; args: string[]; env: Record<string, string> }

const FILE = 'custom-agent.json'
const ENV_NAME = /^[A-Za-z_]\w{0,127}$/u
const MAX_ARGS = 64

/** Normalises a form value into a CustomAgent, or throws what is wrong with it. */
export function parseCustomAgent(value: unknown): CustomAgent {
  const { command, args = [], env = {} } = (value ?? {}) as Partial<CustomAgent>

  if (typeof command !== 'string' || !path.isAbsolute(command))
    throw new Error('The command must be the absolute path of a program.')
  if (!Array.isArray(args) || args.length > MAX_ARGS || args.some((arg) => typeof arg !== 'string'))
    throw new Error(`Arguments must be up to ${String(MAX_ARGS)} strings.`)
  const entries = Object.entries(env)

  if (entries.some(([name, text]) => !ENV_NAME.test(name) || typeof text !== 'string'))
    throw new Error('Environment variables need a name like MY_KEY and a text value.')
  if ([command, ...args, ...Object.values(env)].some((text) => text.includes('\0')))
    throw new Error('The command, arguments and environment can’t contain a null character.')

  return { command, args, env }
}

export function readCustomAgent(dir: string): CustomAgent | null {
  try {
    return parseCustomAgent(JSON.parse(readFileSync(path.join(dir, FILE), 'utf8')))
  } catch {
    return null
  }
}

/** Saves the agent, or with null removes it. The file holds the owner's env, so it is 0600.
 *  With `wx` it only creates the file: anything there, a link too, makes it throw EEXIST. */
export function saveCustomAgent(dir: string, value: unknown, flag: 'w' | 'wx' = 'w'): void {
  if (value === null) return rmSync(path.join(dir, FILE), { force: true })
  const agent = parseCustomAgent(value)

  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, FILE), JSON.stringify(agent), { mode: 0o600, flag })
}

/** A probe in which the saved program stands in for the CLI and the sign-in, found beside the home. */
export function withCustomAgentStatus(
  probe: LocalRuntimeControllerDeps['probeCli'],
): LocalRuntimeControllerDeps['probeCli'] {
  return async (provider, env, agentHome) => {
    if (provider !== 'custom') return probe(provider, env, agentHome)
    const agent = agentHome ? readCustomAgent(path.dirname(agentHome)) : null

    return agent && executable(agent.command)
      ? { installed: true, path: agent.command, loggedIn: true }
      : { installed: false }
  }
}

/** An openab process that hands the saved program's arguments and env to the shim. The env goes
 *  as one value the shim opens for the program alone (acp-shim.mjs), so no name in it reaches
 *  openab or the shim's own Node. */
export function withCustomAgentLaunch(process: RuntimeProcess): RuntimeProcess {
  return {
    stop: () => process.stop(),
    onExit: (listener) => process.onExit(listener),
    start: (options) => {
      const agent =
        options.provider === 'custom' ? readCustomAgent(path.dirname(options.agentHome)) : null

      return process.start(
        agent
          ? {
              ...options,
              secretEnv: {
                ...options.secretEnv,
                NUPHOS_AGENT_ARGS: JSON.stringify(agent.args),
                NUPHOS_AGENT_ENV: JSON.stringify(agent.env),
              },
            }
          : options,
      )
    },
  }
}
