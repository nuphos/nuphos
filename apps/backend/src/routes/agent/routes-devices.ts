import { Hono } from 'hono'
import { z } from 'zod'

import { forgetOwnSignIn } from '@/lib/agent/devices/agent-sign-ins'
import {
  conversationTitlesFor,
  decodeAuditCursor,
  listDeviceExecAudit,
} from '@/lib/agent/devices/audit'
import { deviceAccessDeps, deviceOwner, requireDeviceAccess } from '@/lib/agent/devices/box-access'
import { deleteBox } from '@/lib/agent/devices/box-delete'
import {
  boxBackendUrl,
  boxPausedBy,
  boxState,
  boxesAvailable,
  createBox,
  healBox,
  pauseBox,
  resumeBox,
} from '@/lib/agent/devices/box-instabox'
import { readBoxMetrics } from '@/lib/agent/devices/box-metrics'
import { setTeamUse } from '@/lib/agent/devices/device-grants'
import {
  DEVICE_JOIN_TOKEN_DEFAULT_TTL_SEC,
  DEVICE_JOIN_TOKEN_MAX_TTL_SEC,
  issueDeviceJoinToken,
} from '@/lib/agent/devices/join-tokens'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { holderChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { forgetDeviceShares } from '@/lib/agent/devices/local-share-revoke'
import { isDevicePresent } from '@/lib/agent/devices/presence'
import { revokeComputerUse, stopDeviceTurns } from '@/lib/agent/devices/revoked-turns'
import {
  deleteAgentDevice,
  getAgentDevice,
  listAgentDevicesForUser,
  renameAgentDevice,
  revokeAgentDeviceCredential,
  upsertAgentDevice,
} from '@/lib/agent/devices/store'
import { boxDesktops, ownComputer } from '@/lib/claude-code-preview/session-desktops'
import { AppError } from '@/lib/errors'
import { getTeamMembers } from '@/lib/identity'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import { agent } from './router'
import { createDeviceAgentRoutes } from './routes-device-agents'
import { createDeviceSignInRoutes } from './routes-device-sign-in'
import { createAgentDeviceBoxRoutes } from './routes-devices-box'
import { readTeamIdCandidate } from './team-scope'

import type { DeviceAccessDeps } from '@/lib/agent/devices/box-access'
import type { BoxProvider } from '@/lib/agent/devices/box-instabox'
import type { HolderMessage } from '@/lib/agent/devices/local-runtime/protocol'
import type { AgentDevice, AgentDeviceRegistration } from '@/lib/agent/devices/store'
import type { AuthVariables } from '@/middleware/auth'

const deviceRegistrationSchema = z.object({
  deviceId: z.string().trim().min(1).max(128),
  label: z.string().trim().min(1).max(200),
  platform: z.string().trim().min(1).max(64),
  model: z.string().trim().min(1).max(64).optional(),
  allowLocalExec: z.boolean(),
})

const joinTokenSchema = z.object({
  label: z.string().trim().min(1).max(200).optional(),
  expiresInSec: z
    .number()
    .int()
    .min(60)
    .max(DEVICE_JOIN_TOKEN_MAX_TTL_SEC)
    .default(DEVICE_JOIN_TOKEN_DEFAULT_TTL_SEC),
})

const auditQuerySchema = z.object({
  includeUnfinished: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z
    .string()
    .max(100)
    .refine((value) => decodeAuditCursor(value) !== null, 'Invalid cursor')
    .optional(),
})

export type AgentDeviceRouteDependencies = {
  /** Ends the running turns on a computer that is about to be removed. */
  stopDeviceTurns: typeof stopDeviceTurns
  access: DeviceAccessDeps
  setTeamUse: typeof setTeamUse
  teamMembers: (teamId: string) => Promise<{ id: string; role: string }[]>
  revokeStreams: (devices: AgentDevice[], actorIds: string[], teamId?: string) => Promise<void>
  readMetrics: typeof readBoxMetrics
  upsertAgentDevice: (userId: string, device: AgentDeviceRegistration) => Promise<void>
  getAgentDevice: (userId: string, deviceId: string) => Promise<AgentDevice | null>
  listDeviceExecAudit: typeof listDeviceExecAudit
  conversationTitlesFor: (sessionIds: string[]) => Promise<Map<string, string>>
  boxDesktops: typeof boxDesktops
  ownComputer: typeof ownComputer
  issueJoinToken: typeof issueDeviceJoinToken
  revokeCredential: (userId: string, deviceId: string) => Promise<boolean>
  disconnect: (userId: string, deviceId: string) => Promise<void>
  listDevices: (userId: string) => Promise<AgentDevice[]>
  isOnline: (userId: string, deviceId: string) => Promise<boolean>
  deleteDevice: (userId: string, deviceId: string) => Promise<boolean>
  /** Forgets every team's answers and trusts about a computer that is going away. */
  forgetDeviceShares: typeof forgetDeviceShares
  forgetOwnSignIn: typeof forgetOwnSignIn
  renameDevice: (userId: string, deviceId: string, label: string) => Promise<boolean>
  /** Where a joining machine dials: this deployment's public URL, if it has one. */
  publicUrl: () => string | undefined
  /** Null only in tests that have no Box provider. */
  box: BoxProvider | null
}

const defaultDependencies: AgentDeviceRouteDependencies = {
  access: deviceAccessDeps,
  setTeamUse,
  teamMembers: (teamId) => getTeamMembers(teamId),
  revokeStreams: revokeComputerUse,
  stopDeviceTurns,
  readMetrics: (userId, deviceId, demand) => readBoxMetrics(userId, deviceId, demand),
  upsertAgentDevice,
  getAgentDevice,
  issueJoinToken: issueDeviceJoinToken,
  revokeCredential: revokeAgentDeviceCredential,
  disconnect: async (userId, deviceId) => {
    await tunnelBus().publish(
      holderChannel(userId, deviceId),
      JSON.stringify({ t: 'revoke' } satisfies HolderMessage),
    )
  },
  listDeviceExecAudit,
  conversationTitlesFor,
  boxDesktops,
  ownComputer,
  listDevices: listAgentDevicesForUser,
  isOnline: isDevicePresent,
  deleteDevice: deleteAgentDevice,
  forgetDeviceShares,
  forgetOwnSignIn,
  renameDevice: renameAgentDevice,
  publicUrl: boxBackendUrl,
  // Always on: a team may bring its own instabox account when the deployment has none.
  box: {
    create: createBox,
    pause: pauseBox,
    resume: resumeBox,
    delete: deleteBox,
    heal: healBox,
    available: boxesAvailable,
    state: boxState,
    pausedBy: boxPausedBy,
  },
}

export function createAgentDeviceRoutes(deps: AgentDeviceRouteDependencies = defaultDependencies) {
  const routes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())

  routes.include(createAgentDeviceBoxRoutes(deps))
  routes.include(createDeviceAgentRoutes())
  routes.include(createDeviceSignInRoutes(deps))

  // A computer registers itself; a Box's row is written only by the Box routes.
  routes.handle('agent.devices.put', zv('json', deviceRegistrationSchema), async (c) => {
    const registration = c.req.valid('json')

    if ((await deps.getAgentDevice(c.get('userId'), registration.deviceId))?.box)
      throw new AppError(409, 'device_is_box', 'A computer from Nuphos is not registered this way')
    await deps.upsertAgentDevice(c.get('userId'), registration)

    return c.json({ ok: true })
  })

  // One-time token for `nuphos agent --join`: the machine that uses it becomes
  // this user's device, as if they had signed in there.
  routes.handle('agent.devices.joinTokens.create', zv('json', joinTokenSchema), async (c) => {
    const { label, expiresInSec } = c.req.valid('json')
    const { token, expiresAt } = await deps.issueJoinToken(c.get('userId'), {
      ...(label ? { label } : {}),
      expiresInSec,
      signedInAt: c.get('signedInAt'),
    })

    // Where the joining machine dials: this deployment's public URL.
    return c.json(
      { token, expiresAt: expiresAt.toISOString(), apiUrl: deps.publicUrl() ?? null },
      201,
    )
  })

  // Revokes the credential a join token gave this device and drops its tunnel.
  routes.handle(
    'agent.devices.credential.delete',
    zv('param', z.object({ deviceId: z.string().trim().min(1).max(128) })),
    async (c) => {
      const { deviceId } = c.req.valid('param')
      const { userId } = await requireDeviceAccess(
        c.get('userId'),
        readTeamIdCandidate(c),
        deviceId,
        'owner',
        deps.access,
      )

      if (!(await deps.revokeCredential(userId, deviceId)))
        throw new AppError(404, 'credential_not_found', 'This device has no credential to revoke')
      await deps.disconnect(userId, deviceId)

      return c.json({ ok: true })
    },
  )

  routes.handle(
    'agent.devices.audit.list',
    zv('param', z.object({ deviceId: z.string().trim().min(1).max(128) })),
    zv('query', auditQuerySchema),
    async (c) => {
      const { deviceId } = c.req.valid('param')
      const teamId = readTeamIdCandidate(c)
      const reached = await requireDeviceAccess(
        c.get('userId'),
        teamId,
        deviceId,
        'use',
        deps.access,
      )
      const { userId } = reached
      // Its owner reads all of it; anyone else only what ran for them in this team (#7535).
      const sharedWith =
        deviceOwner(reached) === c.get('userId')
          ? undefined
          : { userId: c.get('userId'), teamId: teamId ?? '' }
      const { limit, before, includeUnfinished } = c.req.valid('query')
      const device = await deps.getAgentDevice(userId, deviceId)

      if (!device) throw new AppError(404, 'device_not_found', 'Device is not registered')
      const page = await deps.listDeviceExecAudit(userId, deviceId, {
        limit,
        ...(includeUnfinished === 'true' ? { includeUnfinished: true } : {}),
        ...(before ? { cursor: before } : {}),
        ...(sharedWith ? { sharedWith } : {}),
      })
      const titles = await deps.conversationTitlesFor([
        ...new Set(page.entries.map((entry) => entry.sessionId)),
      ])

      return c.json({
        entries: page.entries.map((entry) => ({
          id: entry._id?.toHexString() ?? `${entry.sessionId}:${entry.requestedAt.toISOString()}`,
          deviceId: entry.deviceId,
          actorUserId: entry.actorUserId,
          conversationOwnerUserId: entry.conversationOwnerUserId,
          origin: entry.origin,
          teamId: entry.teamId,
          sessionId: entry.sessionId,
          conversationTitle: titles.get(entry.sessionId) ?? null,
          command: entry.command,
          commandRedacted: entry.commandRedacted,
          requestedAt: entry.requestedAt.toISOString(),
          dispatchedAt: entry.dispatchedAt?.toISOString() ?? null,
          finishedAt: entry.finishedAt?.toISOString() ?? null,
          durationMs: entry.durationMs,
          outcome: entry.outcome,
          exitCode: entry.exitCode ?? null,
          reason: entry.reason ?? null,
        })),
        nextCursor: page.nextCursor,
      })
    },
  )

  return routes.mount()
}

agent.route('/', createAgentDeviceRoutes())
