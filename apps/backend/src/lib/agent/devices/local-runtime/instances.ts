import { z } from 'zod'

import { AppError } from '@/lib/errors'

import { tunnelBus } from './bus'
import { runtimePresenceStore } from './presence'
import { agentInstanceSchema } from './protocol'
import { DeviceRuntimeSocket } from './socket'

import type { AgentInstance, RemovableAgent } from './protocol'
import type { DeviceRuntimeSocketDeps } from './socket'

/** The Claude Code tokens a computer found among the items shared with it; never a value. */
const vaultTokensSchema = z.object({
  /** Whose vaults the computer is in. */
  vaults: z.array(z.string().max(64)).max(100),
  tokens: z
    .array(
      z.object({
        owner: z.string().max(64),
        ownerName: z.string().max(200),
        item: z.string().max(128),
      }),
    )
    .max(200),
  /** The one the agent asked about signs in with now, if any. */
  current: z
    .object({ owner: z.string().max(64), item: z.string().max(128) })
    .nullable()
    .optional(),
})

export type VaultTokens = z.infer<typeof vaultTokensSchema>

const responseSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    instance: agentInstanceSchema.optional(),
    display: z.number().int().min(0).max(255).optional(),
    enabled: z.boolean().optional(),
    vault: vaultTokensSchema.optional(),
  }),
  z.object({ ok: z.literal(false), error: z.string().max(500) }),
])

type Target = { userId: string; actorId: string; deviceId: string; teamId: string }
type Options = { deps?: DeviceRuntimeSocketDeps; timeoutMs?: number }
type Answer = { instance?: AgentInstance; display?: number; enabled?: boolean; vault?: VaultTokens }

/** One request over the device's own tunnel; the host answers once and closes. */
function requestInstances(
  target: Target,
  body: {
    method:
      | 'create'
      | 'commit'
      | 'remove'
      | 'reset'
      | 'desktop'
      | 'update'
      | 'autoInstall'
      | 'vaultTokens'
      | 'useVaultToken'
  } & Record<string, unknown>,
  options: Options,
): Promise<Answer> {
  const socket = new DeviceRuntimeSocket(
    { ...target, purpose: 'instances' },
    options.deps ?? { bus: tunnelBus(), presence: runtimePresenceStore() },
  )

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, result: Answer = {}) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.close()
      if (error) reject(error)
      else resolve(result)
    }
    const timer = setTimeout(() => {
      finish(new AppError(504, 'agent_instance_timeout', 'The computer did not answer in time.'))
    }, options.timeoutMs ?? 10_000)

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify(body))
    })
    socket.addEventListener('close', () => {
      finish(new AppError(409, 'runtime_offline', 'The computer disconnected before answering.'))
    })
    socket.addEventListener('message', (event) => {
      try {
        const response = responseSchema.parse(JSON.parse(String(event.data)))

        if (!response.ok) {
          finish(new AppError(409, 'agent_instance_failed', response.error))

          return
        }
        if (
          response.instance &&
          (response.instance.instanceId !== body.instanceId ||
            (body.provider && response.instance.provider !== body.provider))
        )
          throw new Error('The computer returned a different agent instance')
        finish(undefined, response)
      } catch {
        finish(
          new AppError(
            502,
            'agent_instance_invalid_response',
            'The computer returned an invalid answer.',
          ),
        )
      }
    })
    void socket.connect()
  })
}

/** The host records the agent as pending and answers before it starts. Retrying an
 * instance id is idempotent on the host; no second tunnel or cloud credential is used. */
export async function createLocalAgentInstance(
  target: Target,
  instance: AgentInstance,
  options: Options = {},
): Promise<AgentInstance> {
  const { instance: created } = await requestInstances(
    target,
    { method: 'create', ...instance },
    options,
  )

  if (!created)
    throw new AppError(
      502,
      'agent_instance_invalid_response',
      'The computer returned an invalid answer.',
    )

  return created
}

/**
 * Tells the host a sign-in succeeded; the host checks the login itself. An added agent
 * (named by its instance id) is kept from then on; the computer's own agent (named by its
 * provider) is listed signed in at once.
 */
export async function commitLocalAgentInstance(
  target: Target,
  agent: RemovableAgent,
  options: Options = {},
): Promise<void> {
  await requestInstances(target, { method: 'commit', ...agent }, options)
}

/** Stops an agent and deletes what it stored. Removing a gone agent succeeds. */
export async function removeLocalAgentInstance(
  target: Target,
  agent: RemovableAgent,
  options: Options = {},
): Promise<void> {
  // Stopping a starting agent first waits for it, so allow more than a request.
  await requestInstances(target, { method: 'remove', ...agent }, { timeoutMs: 45_000, ...options })
}

/**
 * Signs an agent out but keeps it: the host stops it, deletes every credential it holds and
 * starts it again signed out. Only a host that reports `agentReset` can.
 */
export async function resetLocalAgentInstance(
  target: Target,
  agent: RemovableAgent,
  options: Options = {},
): Promise<void> {
  // Stopping a starting agent first waits for it, as removal does.
  await requestInstances(target, { method: 'reset', ...agent }, { timeoutMs: 45_000, ...options })
}

/** Has the Box hold a desktop for the session, its own if it has one; answers the display. */
export async function openLocalDesktop(
  target: Target,
  sessionId: string,
  options: Options = {},
): Promise<number> {
  // Bringing up Xvnc and XFCE takes seconds.
  const { display } = await requestInstances(
    target,
    { method: 'desktop', sessionId },
    { timeoutMs: 30_000, ...options },
  )

  if (display === undefined)
    throw new AppError(
      502,
      'agent_instance_invalid_response',
      'The computer returned an invalid answer.',
    )

  return display
}

/** Turns the computer's automatic updates on or off; it answers with the switch as it now is. */
export async function setLocalAutoInstall(
  target: Target,
  enabled: boolean,
  options: Options = {},
): Promise<{ enabled: boolean }> {
  const answer = await requestInstances(target, { method: 'autoInstall', enabled }, options)

  if (typeof answer.enabled !== 'boolean')
    throw new AppError(
      502,
      'agent_instance_invalid_response',
      'The computer returned an invalid answer.',
    )

  return { enabled: answer.enabled }
}

/** Has the computer's Nuphos Desktop restart into the update it staged; it refuses while busy. */
export async function updateLocalApp(target: Target, options: Options = {}): Promise<void> {
  await requestInstances(target, { method: 'update' }, options)
}

/** The Claude Code tokens shared with the computer: it opens each item itself, and answers who and which item only. */
export async function listLocalVaultTokens(
  target: Target,
  instanceId?: string,
  options: Options = {},
): Promise<VaultTokens> {
  // Each item is read and opened on the computer.
  const { vault } = await requestInstances(
    target,
    { method: 'vaultTokens', ...(instanceId && { instanceId }) },
    { timeoutMs: 30_000, ...options },
  )

  if (!vault)
    throw new AppError(
      502,
      'agent_instance_invalid_response',
      'The computer returned an invalid answer.',
    )

  return vault
}

/**
 * Has an added Claude Code sign in with a Vault item, or with none again (`null`). The
 * computer keeps which item, never its value, and answers once the agent signs in with it.
 */
export async function useLocalVaultToken(
  target: Target,
  instanceId: string,
  token: { owner: string; item: string } | null,
  options: Options = {},
): Promise<void> {
  // Restarting the agent waits for it to stop, as removal does.
  await requestInstances(
    target,
    { method: 'useVaultToken', instanceId, vault: token },
    { timeoutMs: 45_000, ...options },
  )
}
