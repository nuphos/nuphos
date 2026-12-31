// The custom agent its owner adds from another of their devices. It runs as them on this computer,
// so it is off until they allow it here, and it only adds an agent: it never changes or shows one.

import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { executable } from './agent-cli-apps.ts'
import { userDir } from './controller-types.ts'
import { parseCustomAgent, saveCustomAgent } from './custom-agent.ts'
import { notSaved } from './custom-provider-save.ts'

import type { LocalRuntimeController } from './controller.ts'
import type { CustomAgent } from './custom-agent.ts'

type Instances = ((request: unknown) => Promise<unknown>) | undefined

/** What the backend lets through too: with the rest of the request it fits one tunnel message. */
const MAX_LENGTH = 16_000
const MAX_ENV = 64

/** The switch, an empty file. `nuphos agent --allow-custom-acp` (agent.rs) writes the same one. */
export const remoteAgentSwitch = (dir: string) => path.join(dir, 'custom-agent-remote')

export const allowsRemoteAgent = (dir: string) => existsSync(remoteAgentSwitch(dir))

/** A file this computer can start. A .cmd runs through a shell (cmd-shell.mjs), which would read
 *  the arguments as code. */
function runnable(command: string): boolean {
  try {
    return statSync(command).isFile() && executable(command) && !/\.cmd$/iu.test(command)
  } catch {
    return false
  }
}

/** Saves it only where there is none, and takes back a file it could not finish. */
function create(dir: string, agent: CustomAgent): void {
  try {
    saveCustomAgent(dir, agent, 'wx')
  } catch (error) {
    const exists = (error as NodeJS.ErrnoException).code === 'EEXIST'

    if (!exists) saveCustomAgent(dir, null)
    throw new Error(
      exists
        ? 'This computer already has a Custom ACP.'
        : 'This computer could not add the Custom ACP.',
      { cause: error },
    )
  }
}

export function remoteCustomAgent(
  dataDir: () => string,
  controller: () => LocalRuntimeController,
  on: {
    /** Who hears that the switch was set here. */
    switched?: (() => void)[]
    /** An agent was added from another device. */
    added: () => void
  },
  /** Where the switch is: a `nuphos agent` computer has one for all, the app one per account. */
  switchDir = (userId: string) => userDir(dataDir(), userId),
) {
  const allowed = (userId: string | null): userId is string =>
    userId !== null && allowsRemoteAgent(switchDir(userId))

  /** The backend logs what this throws, so no message repeats a path, an argument or a value. */
  async function add(value: unknown, userId: string | null): Promise<void> {
    if (!allowed(userId))
      throw new Error('Adding a Custom ACP from another device is turned off on this computer.')
    if (controller().state().userId !== userId) throw new Error('The signed-in user changed.')
    const agent = parseCustomAgent(value)

    if (Object.keys(agent.env).length > MAX_ENV || JSON.stringify(agent).length > MAX_LENGTH)
      throw new Error('The program, arguments and environment are too long.')
    if (!runnable(agent.command)) throw new Error('This computer can’t run that program.')
    const dir = userDir(dataDir(), userId)

    create(dir, agent)
    try {
      await controller().instanceRequest({ method: 'adopt', provider: 'custom' })
    } catch (error) {
      saveCustomAgent(dir, null)
      throw new Error('This computer could not add the Custom ACP.', { cause: error })
    }
    on.added()
  }

  return {
    /** The switch, which only this app sets. */
    allow(allow: boolean): void {
      const { userId } = controller().state()

      if (userId === null) return notSaved(new Error('Sign in to Nuphos first.'))
      const dir = switchDir(userId)

      if (allow) {
        mkdirSync(dir, { recursive: true })
        writeFileSync(remoteAgentSwitch(dir), '', { mode: 0o600 })
      } else rmSync(remoteAgentSwitch(dir), { force: true })
      for (const tell of on.switched ?? []) tell()
    },
    /** Adds the switch to the status and `method: 'setCustomAgent'` to the instance requests, both
     *  for the account the tunnel is made for. */
    wrap<S extends object>(status: () => S, instances: Instances) {
      const { userId } = controller().state()
      const withSwitch = () => ({
        ...status(),
        ...(allowed(userId) && { customAgentRemote: true }),
      })
      const handle = async (request: unknown) => {
        const { method, agent } = (request ?? {}) as { method?: unknown; agent?: unknown }

        if (method !== 'setCustomAgent') return instances?.(request)
        await add(agent, userId)

        return {}
      }

      return [withSwitch, instances && handle] as const
    },
  }
}
