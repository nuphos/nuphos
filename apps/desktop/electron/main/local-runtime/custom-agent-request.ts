// The custom agent its owner adds from another of their devices. It runs as them on this computer,
// so it is off until they allow it here, and it only adds an agent: it never changes or shows one.

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { executable } from './agent-cli-apps.ts'
import { userDir } from './controller-types.ts'
import { parseCustomAgent, readCustomAgent, saveCustomAgent } from './custom-agent.ts'
import { notSaved } from './custom-provider.ts'

import type { LocalRuntimeController } from './controller.ts'

type Instances = ((request: unknown) => Promise<unknown>) | undefined

const switchFile = (dir: string) => path.join(dir, 'custom-agent-remote')

export const allowsRemoteAgent = (dir: string) => existsSync(switchFile(dir))

export function remoteCustomAgent(
  dataDir: () => string,
  controller: () => LocalRuntimeController,
  sendStatus: () => void,
  broadcastState: () => void,
) {
  const signedInDir = () => {
    const { userId } = controller().state()

    return userId === null ? null : userDir(dataDir(), userId)
  }

  /** The backend logs what this throws, so no message repeats a path, an argument or a value. */
  async function add(value: unknown): Promise<void> {
    const dir = signedInDir()

    if (!dir || !allowsRemoteAgent(dir))
      throw new Error('Adding a Custom ACP from another device is turned off on this computer.')
    if (readCustomAgent(dir)) throw new Error('This computer already has a Custom ACP.')
    const agent = parseCustomAgent(value)

    // A .cmd runs through a shell (cmd-shell.mjs), which would read the arguments as code.
    if (!executable(agent.command) || /\.cmd$/iu.test(agent.command))
      throw new Error('This computer can’t run that program.')
    try {
      saveCustomAgent(dir, agent)
      await controller().instanceRequest({ method: 'adopt', provider: 'custom' })
    } catch {
      saveCustomAgent(dir, null)
      throw new Error('This computer could not add the Custom ACP.')
    }
  }

  return {
    /** The switch, which only this app sets. */
    allow(allowed: boolean): void {
      const dir = signedInDir()

      if (!dir) return notSaved(new Error('Sign in to Nuphos first.'))
      if (allowed) {
        mkdirSync(dir, { recursive: true })
        writeFileSync(switchFile(dir), '', { mode: 0o600 })
      } else rmSync(switchFile(dir), { force: true })
      sendStatus()
      broadcastState()
    },
    /** Adds the switch to the status and `method: 'setCustomAgent'` to the instance requests. */
    wrap<S extends object>(status: () => S, instances: Instances) {
      const withSwitch = () => {
        const dir = signedInDir()

        return { ...status(), ...(dir && allowsRemoteAgent(dir) && { customAgentRemote: true }) }
      }
      const handle = async (request: unknown) => {
        const { method, agent } = (request ?? {}) as { method?: unknown; agent?: unknown }

        if (method !== 'setCustomAgent') return instances?.(request)
        await add(agent)

        return {}
      }

      return [withSwitch, instances && handle] as const
    },
  }
}
