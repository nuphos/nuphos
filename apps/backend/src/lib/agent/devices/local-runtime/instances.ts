import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

import { tunnelBus } from './bus'
import { REFUSALS, responseSchema } from './instance-answers'
import { runtimePresenceStore } from './presence'
import { DeviceRuntimeSocket } from './socket'

import type { InstanceAnswer, VaultShared, VaultTokens } from './instance-answers'
import type { AgentInstance, RemovableAgent } from './protocol'
import type { DeviceRuntimeSocketDeps } from './socket'

export type Target = { userId: string; actorId: string; deviceId: string; teamId: string }
export type Options = { deps?: DeviceRuntimeSocketDeps; timeoutMs?: number }
type RequestBody = {
  method:
    | 'create'
    | 'commit'
    | 'install'
    | 'remove'
    | 'reset'
    | 'desktop'
    | 'update'
    | 'agentUpdate'
    | 'autoInstall'
    | 'memoryProtection'
    | 'vaultTokens'
    | 'useVaultToken'
    | 'vaultList'
    | 'vaultGet'
    | 'setCustomAgent'
    | 'customProvider'
    | 'setCustomProvider'
    | 'checkCustomProvider'
} & Record<string, unknown>

export const invalidAnswer = () =>
  new AppError(502, 'agent_instance_invalid_response', 'The computer returned an invalid answer.')

/** One request over the device's own tunnel; the host answers once and closes. */
export function requestInstances(
  target: Target,
  body: RequestBody,
  options: Options,
): Promise<InstanceAnswer> {
  const socket = new DeviceRuntimeSocket(
    { ...target, purpose: 'instances' },
    options.deps ?? { bus: tunnelBus(), presence: runtimePresenceStore() },
  )

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, result: InstanceAnswer = {}) => {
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
          const status = response.code && REFUSALS[response.code]
          const code = status ? response.code! : 'agent_instance_failed'

          logEvent('warn', 'agent.local_runtime.instance_request_failed', {
            user_id: target.userId,
            actor_id: target.actorId,
            device_id: target.deviceId,
            team_id: target.teamId,
            method: body.method,
            error_code: code,
            reason: response.error,
          })
          finish(new AppError(status || 409, code, response.error))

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
        finish(invalidAnswer())
      }
    })
    void socket.connect()
  })
}

export async function requestField<K extends keyof InstanceAnswer>(
  target: Target,
  body: RequestBody,
  field: K,
  options: Options = {},
): Promise<NonNullable<InstanceAnswer[K]>> {
  const value = (await requestInstances(target, body, options))[field]

  if (value === undefined) throw invalidAnswer()

  return value
}

/** The host records the agent as pending and answers before it starts. Retrying an
 * instance id is idempotent on the host; no second tunnel or cloud credential is used. */
export function createLocalAgentInstance(
  target: Target,
  instance: AgentInstance,
  options: Options = {},
): Promise<AgentInstance> {
  return requestField(target, { method: 'create', ...instance }, 'instance', options)
}

/** Tells the host a sign-in succeeded; the host checks the login itself. An added agent (named by
 *  its instance id) is kept from then on; the computer's own (named by its provider) is listed
 *  signed in at once. */
export async function commitLocalAgentInstance(
  target: Target,
  agent: RemovableAgent,
  options: Options = {},
): Promise<void> {
  // The host checks the CLI's login, and may start the agent, before it answers; a first
  // start can take longer than a request, as stopping one for removal does.
  await requestInstances(target, { method: 'commit', ...agent }, { timeoutMs: 45_000, ...options })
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

/** Has the computer hold a desktop for the session, its own if it has one; answers the display. */
export function openLocalDesktop(
  target: Target,
  sessionId: string,
  options: Options = {},
): Promise<number> {
  // Bringing up Xvnc and XFCE takes seconds.
  return requestField(target, { method: 'desktop', sessionId }, 'display', {
    timeoutMs: 30_000,
    ...options,
  })
}

/** Turns the computer's automatic updates on or off; it answers with the switch as it now is. */
export async function setLocalAutoInstall(
  target: Target,
  enabled: boolean,
  options: Options = {},
): Promise<{ enabled: boolean }> {
  return {
    enabled: await requestField(target, { method: 'autoInstall', enabled }, 'enabled', options),
  }
}

/** Has the computer's Nuphos Desktop restart into the update it staged; it refuses while busy. */
export async function updateLocalApp(target: Target, options: Options = {}): Promise<void> {
  await requestInstances(target, { method: 'update' }, options)
}

/** The Claude Code tokens shared with the computer: it opens each item itself, and answers who and which item only. */
export function listLocalVaultTokens(
  target: Target,
  instanceId?: string,
  options: Options = {},
): Promise<VaultTokens> {
  // Each item is read and opened on the computer.
  return requestField(
    target,
    { method: 'vaultTokens', ...(instanceId && { instanceId }) },
    'vault',
    { timeoutMs: 30_000, ...options },
  )
}

/**
 * Has a Claude Code sign in with a Vault item, or with none again (`null`): an added one by
 * `instanceId`, else the computer's own. The computer keeps which item, never its value, and
 * answers once the agent signs in with it.
 */
export async function useLocalVaultToken(
  target: Target,
  instanceId: string | undefined,
  token: { owner: string; item: string } | null,
  options: Options = {},
): Promise<void> {
  // Restarting the agent waits for it to stop, as removal does.
  await requestInstances(
    target,
    { method: 'useVaultToken', ...(instanceId && { instanceId }), vault: token },
    { timeoutMs: 45_000, ...options },
  )
}

/** Every item shared with the computer, by owner and name; the computer lists them, never a value. */
export function listLocalVaultItems(target: Target, options: Options = {}): Promise<VaultShared> {
  return requestField(target, { method: 'vaultList' }, 'shared', options)
}

/**
 * Has the computer open one item shared with it, with its own key, into a file only its OS
 * user can read. Only the file's path comes back; the value stays on the computer.
 */
export function readLocalVaultItem(
  target: Target,
  ref: { owner: string; item: string },
  options: Options = {},
): Promise<string> {
  return requestField(target, { method: 'vaultGet', vault: ref }, 'path', {
    timeoutMs: 30_000,
    ...options,
  })
}
