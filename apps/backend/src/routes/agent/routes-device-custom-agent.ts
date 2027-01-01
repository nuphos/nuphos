import { z } from 'zod'

import { isPendingRemoval } from '@/lib/agent/devices/agent-registry'
import { nameCustomAgent } from '@/lib/agent/devices/agent-registry-store'
import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { setLocalCustomAgent } from '@/lib/agent/devices/local-runtime/custom-agent'
import { AppError } from '@/lib/errors'
import { requireRecentVerification } from '@/lib/identity/step-up'
import { logEvent } from '@/lib/observability'
import { zv } from '@/lib/validate'

import { assertSealedSettings } from './device-settings-sealed'

import type { HostDevice } from './device-agent-host'
import type {
  forgetAgentAddition,
  recordAgentAddition,
} from '@/lib/agent/devices/agent-registry-store'
import type { settleIfConnected } from '@/lib/agent/devices/pending-removals'
import type { AuthVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'
import type { Context } from 'hono'

// The host checks the program itself. A request over the tunnel is at most 16,384 characters.
const beside = z.object({
  teamId: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1).max(100).optional(),
})
const programSchema = beside
  .extend({
    command: z.string().trim().min(1).max(4096),
    args: z.array(z.string()).max(64).default([]),
    env: z.record(z.string(), z.string()).default({}),
  })
  .refine(({ env }) => Object.keys(env).length <= 64, {
    message: 'A Custom ACP can have up to 64 environment variables.',
  })
  .refine(
    ({ command, args, env }) =>
      ![command, ...args, ...Object.values(env)].some((text) => text.includes('\0')),
    { message: 'The command, arguments and environment can’t contain a null character.' },
  )
  .refine(({ command, args, env }) => JSON.stringify({ command, args, env }).length <= 16_000, {
    message: 'The program, arguments and environment are too long.',
  })
/** In an end-to-end encrypted team the sender's device seals the program for the computer. */
const customSchema = z.union([beside.extend({ sealed: z.string().max(16_000) }), programSchema])

export const customAgentDeps = {
  setCustomAgent: setLocalCustomAgent,
  nameCustomAgent,
  verifyRecently: requireRecentVerification,
  assertSealed: assertSealedSettings,
}

export type CustomAgentDeps = typeof customAgentDeps

/**
 * Runs a program of the owner's choosing on their computer, so no one else may, and only once
 * they allowed it there. Nothing of the program is kept, logged or answered here.
 */
export function customAgentRoute(
  routes: Router<'/agent', { Variables: AuthVariables }>,
  deps: CustomAgentDeps & {
    hostDevice: (
      c: Context<{ Variables: AuthVariables }>,
      level: 'owner',
      teamId?: string,
    ) => Promise<HostDevice>
    recordAddition: typeof recordAgentAddition
    forgetAddition: typeof forgetAgentAddition
    settle: typeof settleIfConnected
  },
) {
  routes.handle('agent.devices.agents.custom.put', zv('json', customSchema), async (c) => {
    const { teamId, label, ...program } = c.req.valid('json')
    const { target, device, presence } = await deps.hostDevice(c, 'owner', teamId)
    const { userId, deviceId, actorId } = target

    await deps.assertSealed(target.teamId, program)

    if (!presence.status?.customAgentRemote)
      throw new AppError(
        409,
        'custom_agent_remote_disabled',
        'Allow adding a Custom ACP from your other devices in Nuphos on this computer first.',
      )
    // Removed while the computer was away, the earlier one goes first: that removal, run later,
    // would delete this one instead.
    if (isPendingRemoval({ provider: 'custom' }, device.removedAgents ?? [])) {
      void deps.settle(userId, deviceId).catch(() => undefined)
      throw new AppError(
        409,
        'agent_removal_pending',
        'This computer is still removing its earlier Custom ACP. Try again in a minute.',
      )
    }
    // Last, so no one signs in again only to be refused. Every account proves itself, one without
    // two-factor by signing in, and only a sign-in session can: no token or agent run has one.
    await deps.verifyRecently(actorId, c.get('sessionId'), true)
    await deps.setCustomAgent(target, program)
    // Its card says it came from another device, and when, until it is removed.
    await deps.forgetAddition(userId, deviceId, 'custom')
    await deps.recordAddition(userId, deviceId, {
      instanceId: 'custom',
      userId: actorId,
      at: new Date(),
    })
    if (label) await deps.nameCustomAgent(userId, deviceId, label)
    logEvent('info', 'agent.device.custom_agent_added', {
      actor_id: actorId,
      device_id: deviceId,
      team_id: target.teamId,
    })

    return c.json(
      { provider: 'custom', runtimeId: localRuntimeId({ ...target, provider: 'custom' }) },
      201,
    )
  })
}
