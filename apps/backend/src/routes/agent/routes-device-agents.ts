import { randomUUID } from 'node:crypto'

import { Hono } from 'hono'
import { z } from 'zod'

import { requireDeviceAccess } from '@/lib/agent/devices/box-access'
import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { setLocalCustomAgent } from '@/lib/agent/devices/local-runtime/custom-agent'
import {
  createLocalAgentInstance,
  removeLocalAgentInstance,
} from '@/lib/agent/devices/local-runtime/instances'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { settleIfConnected } from '@/lib/agent/devices/pending-removals'
import { LOCAL_AGENT_PROVIDERS } from '@/lib/agent/devices/local-runtime/protocol'
import {
  forgetAgentAddition,
  nameCustomAgent,
  recordAgentAddition,
  recordAgentRemoval,
  removeDeviceAgent,
  renameDeviceAgent,
} from '@/lib/agent/devices/agent-registry-store'
import { isActiveTeamMember } from '@/lib/agent/devices/store'
import { tooOldFor } from '@/lib/agent/devices/local-runtime/first-host-version'
import { runtimeLabel } from '@/lib/claude-code-preview/runtime-provider'
import { AppError } from '@/lib/errors'
import { isTeamIdShape } from '@/lib/team-id'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import { existingAgent } from './device-agent-host'
import { vaultTokenDeps, vaultTokenRoutes } from './routes-device-vault-tokens'
import { readTeamIdCandidate } from './team-scope'

import type { HostDevice } from './device-agent-host'
import type { VaultTokenDeps } from './routes-device-vault-tokens'
import type { DeviceAccessLevel } from '@/lib/agent/devices/box-access'
import type { RemovableAgent } from '@/lib/agent/devices/local-runtime/protocol'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

const createSchema = z.object({
  teamId: z.string().trim().min(1).max(64).optional(),
  // The custom agent is the owner's to set, by its own route; it has no instances.
  provider: z.enum(LOCAL_AGENT_PROVIDERS).exclude(['custom']),
  label: z.string().trim().min(1).max(100).optional(),
  // A retry keeps the same id, so a lost response never creates a duplicate.
  instanceId: z.string().uuid().optional(),
})

// The host checks the program itself. A request over the tunnel is at most 16,384 characters.
const customSchema = z
  .object({
    teamId: z.string().trim().min(1).max(64).optional(),
    label: z.string().trim().min(1).max(100).optional(),
    command: z.string().trim().min(1).max(4096),
    args: z.array(z.string()).max(64).default([]),
    env: z.record(z.string(), z.string()).default({}),
  })
  .refine(({ command, args, env }) => JSON.stringify({ command, args, env }).length <= 16_000, {
    message: 'The program, arguments and environment are too long.',
  })

// An empty label gives the agent back its default name.
const renameSchema = z.object({
  teamId: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().max(100),
})

export type DeviceAgentRouteDeps = {
  requireAccess: typeof requireDeviceAccess
  isMember: typeof isActiveTeamMember
  getPresence: ReturnType<typeof runtimePresenceStore>['get']
  createInstance: typeof createLocalAgentInstance
  removeInstance: typeof removeLocalAgentInstance
  setCustomAgent: typeof setLocalCustomAgent
  nameCustomAgent: typeof nameCustomAgent
  forgetAgent: typeof removeDeviceAgent
  renameAgent: typeof renameDeviceAgent
  recordAddition: typeof recordAgentAddition
  forgetAddition: typeof forgetAgentAddition
  recordRemoval: typeof recordAgentRemoval
  settle: typeof settleIfConnected
} & VaultTokenDeps

export function createDeviceAgentRoutes(
  deps: DeviceAgentRouteDeps = {
    requireAccess: requireDeviceAccess,
    isMember: isActiveTeamMember,
    getPresence: (userId, deviceId) => runtimePresenceStore().get(userId, deviceId),
    createInstance: createLocalAgentInstance,
    removeInstance: removeLocalAgentInstance,
    setCustomAgent: setLocalCustomAgent,
    nameCustomAgent,
    ...vaultTokenDeps,
    forgetAgent: removeDeviceAgent,
    renameAgent: renameDeviceAgent,
    recordAddition: recordAgentAddition,
    forgetAddition: forgetAgentAddition,
    recordRemoval: recordAgentRemoval,
    settle: settleIfConnected,
  },
) {
  const routes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())

  const authorized = async (
    c: Context<{ Variables: AuthVariables }>,
    level: DeviceAccessLevel,
    candidate?: string,
  ) => {
    const userId = c.get('userId')
    const deviceId = c.req.param('deviceId') ?? ''
    const teamId = readTeamIdCandidate(c, candidate)

    if (!teamId || !isTeamIdShape(teamId) || !(await deps.isMember(userId, teamId)))
      throw new AppError(404, 'device_not_found', 'Device is not available in this team')

    return {
      userId,
      deviceId,
      teamId,
      device: await deps.requireAccess(userId, teamId, deviceId, level),
    }
  }

  /** Adding or removing an agent configures the computer, which whoever uses it may do;
   *  both need a host that supports it. */
  const hostDevice = async (
    c: Context<{ Variables: AuthVariables }>,
    level: DeviceAccessLevel,
    candidate?: string,
  ): Promise<HostDevice> => {
    const { userId, deviceId, teamId, device } = await authorized(c, level, candidate)
    const presence = await deps.getPresence(device.userId, deviceId)

    if (presence?.status?.agentInstances !== true)
      throw new AppError(
        409,
        'agent_instances_unavailable',
        'Update Nuphos on this computer and connect it before adding another agent.',
      )

    return {
      target: { userId: device.userId, actorId: userId, deviceId, teamId },
      device,
      presence,
    }
  }

  routes.handle('agent.devices.agents.create', zv('json', createSchema), async (c) => {
    const body = c.req.valid('json')
    const host = await hostDevice(c, 'use', body.teamId)
    const { target, device } = host

    if (tooOldFor(host.presence, body.provider))
      throw new AppError(
        409,
        'runtime_outdated',
        `Nuphos on this computer is too old to add ${runtimeLabel(body.provider)}. Update it there, then try again.`,
      )
    const { deviceId } = target

    const instanceId = body.instanceId ?? randomUUID()
    // The host answers an id it has as a retry, so only a new agent is noted, and before the
    // host makes it: a status report then never lists the agent without its addition.
    const added = !existingAgent(host, instanceId)

    if (added)
      await deps.recordAddition(device.userId, deviceId, {
        instanceId,
        userId: target.actorId,
        at: new Date(),
      })
    let instance: Awaited<ReturnType<typeof deps.createInstance>>

    try {
      instance = await deps.createInstance(target, {
        instanceId,
        provider: body.provider,
        label: body.label ?? runtimeLabel(body.provider),
      })
    } catch (error) {
      if (added) await deps.forgetAddition(device.userId, deviceId, instanceId)
      throw error
    }

    return c.json(
      {
        ...instance,
        runtimeId: localRuntimeId({ userId: device.userId, deviceId, ...instance }),
      },
      201,
    )
  })

  // Runs a program of the owner's choosing on their computer, so no one else may, and only once
  // they allowed it there. Nothing of the program is kept, logged or answered here.
  routes.handle('agent.devices.agents.custom.put', zv('json', customSchema), async (c) => {
    const { teamId, label, command, args, env } = c.req.valid('json')
    const { target, presence } = await hostDevice(c, 'owner', teamId)

    if (!presence.status?.customAgentRemote)
      throw new AppError(
        409,
        'custom_agent_remote_disabled',
        'Allow adding a Custom ACP from your other devices in Nuphos on this computer first.',
      )
    await deps.setCustomAgent(target, { command, args, env })
    if (label) await deps.nameCustomAgent(target.userId, target.deviceId, label)

    return c.json(
      { provider: 'custom', runtimeId: localRuntimeId({ ...target, provider: 'custom' }) },
      201,
    )
  })

  // Names live in the device's agent registry, so this works with the computer offline.
  // `:agent` is an added agent's instance id, or the provider for the computer's own.
  routes.handle('agent.devices.agents.update', zv('json', renameSchema), async (c) => {
    const { teamId, label } = c.req.valid('json')
    const { device, deviceId } = await authorized(c, 'use', teamId)

    if (!(await deps.renameAgent(device.userId, deviceId, c.req.param('agent'), label)))
      throw new AppError(404, 'agent_not_found', 'This agent is not registered on that computer.')

    return c.json({ ok: true })
  })

  /**
   * A computer that cannot delete its agent now: offline (with `force`), or a person's own
   * computer from before agents could be removed for good, for its own agent (#6501). The agent
   * leaves the workspace at once and the computer deletes it once it reports in and can (see
   * pending-removals). Undefined when the computer can remove it directly.
   */
  const queuedRemoval = async (c: Context<{ Variables: AuthVariables }>, agent: RemovableAgent) => {
    const force = c.req.query('force') === 'true'

    if (!force && 'instanceId' in agent) return undefined
    const { userId, deviceId, teamId, device } = await authorized(c, 'use')
    const presence = await deps.getPresence(device.userId, deviceId)
    const removesOwn = 'instanceId' in agent || device.box || presence?.status?.agentInventory

    if (removesOwn && (!force || presence)) return undefined
    // Marked first: a report that lands between the two writes cannot register it again.
    await deps.recordRemoval(device.userId, deviceId, {
      id: randomUUID(),
      agent,
      actorId: userId,
      teamId,
      at: new Date(),
    })
    await deps.forgetAgent(device.userId, deviceId, agent)
    // It may have reconnected meanwhile, after its report already came and went.
    void deps.settle(device.userId, deviceId).catch(() => undefined)

    return c.body(null, 204)
  }

  // `:agent` as for rename.
  routes.handle('agent.devices.agents.delete', async (c) => {
    const id = c.req.param('agent')
    const provider = z.enum(LOCAL_AGENT_PROVIDERS).safeParse(id)
    const agent: RemovableAgent | undefined = z.string().uuid().safeParse(id).success
      ? { instanceId: id }
      : provider.success
        ? { provider: provider.data }
        : undefined

    if (!agent) throw new AppError(400, 'agent_not_removable', 'This agent cannot be removed.')
    const queued = await queuedRemoval(c, agent)

    if (queued) return queued
    const { target } = await hostDevice(c, 'use')

    await deps.removeInstance(target, agent)
    // Removing is the only way an agent leaves the list once it has been signed in.
    await deps.forgetAgent(target.userId, target.deviceId, agent)

    return c.body(null, 204)
  })

  vaultTokenRoutes(routes, { hostDevice, ...deps })

  return routes
}
