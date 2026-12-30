import { Hono } from 'hono'
import { z } from 'zod'

import {
  deviceAccess,
  listAccessibleDevices,
  losingUse,
  memberAccess,
  requireBoxDeletion,
  requireDeviceAccess,
  requireDeviceOwner,
} from '@/lib/agent/devices/box-access'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import { clientAccess, deviceView } from './device-view'
import { readTeamIdCandidate } from './team-scope'

import type { ClientAccess } from './device-view'
import type { AgentDeviceRouteDependencies } from './routes-devices'
import type { AgentDevice } from '@/lib/agent/devices/store'
import type { AuthVariables } from '@/middleware/auth'

// Boxes: cloud machines made for the caller, listed and driven as their devices.

const deviceParam = z.object({ deviceId: z.string().trim().min(1).max(128) })
const boxAccessSchema = z.object({
  everyone: z.boolean(),
  userIds: z.array(z.string().trim().min(1).max(64)).max(500),
})
const boxCreateSchema = z.object({
  label: z.string().trim().min(1).max(200).optional(),
  teamId: z.string().trim().min(1).max(64).optional(),
  /** One of the sizes the Boxes section lists; the smallest when left out. */
  vcpus: z.number().int().min(1).max(1024).optional(),
  /** Whom it is shared with besides its creator and the admins; no one when left out. */
  access: boxAccessSchema.optional(),
  instaboxAccountId: z.string().trim().min(1).max(64).optional(),
})

/** Unnamed Boxes count up: "Computer 1", "Computer 2", … after the highest the caller has. */
export function nextBoxLabel(labels: string[]): string {
  const taken = labels
    .map((label) => /^Computer (\d+)$/u.exec(label)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number)

  return `Computer ${String(Math.max(0, ...taken) + 1)}`
}

export function createAgentDeviceBoxRoutes(deps: AgentDeviceRouteDependencies) {
  const routes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())
  const viewOrGone = async (device: AgentDevice, level: ClientAccess, online?: boolean) => {
    const view = await deviceView(deps, device, level, online)

    if (!view) throw new AppError(404, 'not_found', 'This computer no longer exists')

    return view
  }
  const requireBoxes = () => {
    if (!deps.box)
      throw new AppError(503, 'box_unavailable', 'Computers from Nuphos are off on this deployment')

    return deps.box
  }

  // The caller's own devices, online or not; a Box carries its machine's state.
  routes.handle('agent.devices.list', async (c) => {
    const userId = c.get('userId')
    const teamId = readTeamIdCandidate(c)
    // Only devices the viewer may use are listed, so only they get metrics read or demanded.
    const devices = await listAccessibleDevices(userId, teamId, deps.access)
    const role = teamId ? await deps.access.role(userId, teamId) : null
    const demand = c.req.query('metrics') === 'true'

    return c.json({
      boxAvailable: deps.box?.available() ?? false,
      canCreateBox: role === 'ADMINISTRATOR',
      devices: (
        await Promise.all(
          devices.map(async (device) => {
            const level = deviceAccess(device, userId, teamId) ?? 'use'
            const view = await deviceView(deps, device, clientAccess(device, level, userId, teamId))

            return view
              ? {
                  ...view,
                  // An administrator deletes any Box of the team, as `requireBoxDeletion` allows.
                  canDelete:
                    level === 'owner' || (role === 'ADMINISTRATOR' && device.box !== undefined),
                  // The host reports under its transport owner, never the viewer.
                  ...(view.online
                    ? await deps.readMetrics(device.userId, device.deviceId, demand)
                    : { metrics: null, metricsStatus: 'offline', metricsReceivedAt: null }),
                  ...(await deps.ownComputer(
                    { ...device, managesBox: Boolean(device.box) },
                    userId,
                  )),
                  // A Box's displays besides its own, for the desktop's screen switcher.
                  ...(view.box && view.online
                    ? {
                        desktops: await deps.boxDesktops(
                          device.userId,
                          device.deviceId,
                          userId,
                          teamId,
                        ),
                      }
                    : {}),
                }
              : null
          }),
        )
      ).filter((view) => view !== null),
    })
  })

  // A computer from Nuphos: a cloud machine made for this user, joined with its own one-time
  // token. With `instaboxAccountId` it is on that team account, which instabox bills, not the
  // deployment's. Older clients ask under `/devices/boxes`.
  for (const id of ['agent.devices.create', 'agent.devices.boxes.create'] as const) {
    routes.handle(id, zv('json', boxCreateSchema), async (c) => {
      const box = requireBoxes()
      const { label, teamId: requestedTeamId, vcpus, access: requested } = c.req.valid('json')
      const teamId = readTeamIdCandidate(c, requestedTeamId)

      if (!teamId)
        throw new AppError(400, 'team_required', 'A computer from Nuphos is made in a team')
      if ((await deps.access.role(c.get('userId'), teamId)) !== 'ADMINISTRATOR')
        throw new AppError(
          403,
          'forbidden',
          'Only team administrators can create a computer from Nuphos',
        )
      // Stored with the machine itself, so it is never made without the access asked for.
      const shared = requested && memberAccess(await deps.teamMembers(teamId), requested)
      const device = await box.create(
        c.get('userId'),
        teamId,
        label ?? nextBoxLabel((await deps.listDevices(c.get('userId'))).map((d) => d.label)),
        { vcpus, shared, accountId: c.req.valid('json').instaboxAccountId },
      )

      return c.json(await viewOrGone(device, 'owner'), 201)
    })
  }

  // Desktop 0.130 and older ask here for an instabox link to a Box's desktop, which instabox
  // no longer gives a workspace key (#4100). Whoever uses it now opens it through its host,
  // as the owner's computers open; these releases do that too once the device list offers it, and
  // come here only while the host is not connected, when there is nothing to show yet.
  routes.handle('agent.devices.box.desktop.create', zv('param', deviceParam), async (c) => {
    await requireDeviceAccess(
      c.get('userId'),
      readTeamIdCandidate(c),
      c.req.valid('param').deviceId,
      'use',
      deps.access,
    )
    throw new AppError(409, 'box_state', 'The computer is not connected yet')
  })

  // Only the owner renames a computer, a Box or not: its name is theirs, not its users' (#7535).
  routes.handle(
    'agent.devices.update',
    zv('param', deviceParam),
    zv('json', z.object({ label: z.string().trim().min(1).max(200) })),
    async (c) => {
      const { deviceId } = c.req.valid('param')
      const { label } = c.req.valid('json')

      const device = await requireDeviceOwner(
        c.get('userId'),
        readTeamIdCandidate(c),
        deviceId,
        'Only the owner of this computer can rename it.',
        deps.access,
      )

      if (!(await deps.renameDevice(device.userId, deviceId, label)))
        throw new AppError(404, 'not_found', `No device ${deviceId}`)

      return c.json({ ok: true })
    },
  )

  // Only a machine Nuphos made pauses and wakes; any other computer hears so on every deployment,
  // with or without the provider. Older clients ask under `/box`.
  const pausable = async (userId: string, teamId: string | undefined, deviceId: string) => {
    const device = await requireDeviceAccess(userId, teamId, deviceId, 'use', deps.access)

    if (!device.box)
      throw new AppError(409, 'not_pausable', 'Only a computer from Nuphos pauses and wakes')

    return {
      device,
      level: clientAccess(device, deviceAccess(device, userId, teamId) ?? 'use', userId, teamId),
    }
  }

  for (const prefix of ['agent.devices', 'agent.devices.box'] as const) {
    routes.handle(`${prefix}.pause.create`, zv('param', deviceParam), async (c) => {
      const { device: target, level } = await pausable(
        c.get('userId'),
        readTeamIdCandidate(c),
        c.req.valid('param').deviceId,
      )
      const device = await requireBoxes().pause(target.userId, target.deviceId)

      return c.json(await viewOrGone(device, level, false))
    })

    routes.handle(`${prefix}.resume.create`, zv('param', deviceParam), async (c) => {
      const { device: target, level } = await pausable(
        c.get('userId'),
        readTeamIdCandidate(c),
        c.req.valid('param').deviceId,
      )
      const device = await requireBoxes().resume(target.userId, target.deviceId)

      return c.json(await viewOrGone(device, level))
    })
  }

  // Who may use a Box: only its owner decides (#7535). Whoever loses access has their open
  // terminal, CUA and chat streams on it closed; a one-shot exec already sent finishes.
  routes.handle(
    'agent.devices.box.access.put',
    zv('param', deviceParam),
    zv('json', boxAccessSchema),
    async (c) => {
      const teamId = readTeamIdCandidate(c)
      const device = await requireDeviceOwner(
        c.get('userId'),
        teamId,
        c.req.valid('param').deviceId,
        'Only the owner of this computer can change who it is shared with.',
        deps.access,
      )
      const boxTeam = device.box?.teamId ?? ''
      const members = await deps.teamMembers(boxTeam)
      const access = memberAccess(members, c.req.valid('json'))
      const by = { actorUserId: c.get('userId'), via: 'box_access' as const }

      if (!(await deps.setTeamUse(device.userId, device.deviceId, boxTeam, access, by)))
        throw new AppError(404, 'device_not_found', 'Device is not available')
      const memberIds = members.map((member) => member.id)

      await deps.revokeStreams([device], losingUse(memberIds, device, access), boxTeam)

      return c.json({ access })
    },
  )

  // Removes a computer, online or not, credential and agents with it. A machine Nuphos made goes
  // with it; any other registers again when Nuphos opens there, with who signed its agents in
  // kept (store). Older clients remove a machine Nuphos made at `/box`.
  for (const id of ['agent.devices.delete', 'agent.devices.box.delete'] as const)
    routes.handle(id, zv('param', deviceParam), async (c) => {
      const { deviceId } = c.req.valid('param')
      const { userId, box } = await requireBoxDeletion(
        c.get('userId'),
        readTeamIdCandidate(c),
        deviceId,
        deps.access,
      )

      if (box) {
        // A machine still pausing throws here and stays usable, credential and all.
        const killed = await requireBoxes().delete(userId, deviceId)

        // After the row is gone, a failure here leaves these rows to the startup orphan sweep.
        await deps.forgetDeviceShares(userId, deviceId)

        // Removed either way; the caller hears when its machine may still run at the provider.
        return c.json({ ok: true, ...(killed ? {} : { machineLeft: true }) })
      }
      // Forgotten before the delete, so a failure here leaves the computer registered and
      // deletable again, rather than leaving these rows behind with nothing left to match.
      await deps.forgetDeviceShares(userId, deviceId)
      await deps.stopDeviceTurns(userId, deviceId)
      await deps.deleteDevice(userId, deviceId)
      // An online computer is told it was removed and stops, rather than registering again. The
      // record is gone either way, so a failure here is logged, never the removal's.
      await Promise.all([
        deps.revokeCredential(userId, deviceId),
        deps.disconnect(userId, deviceId),
      ]).catch((error) =>
        logError('agent.device.disconnect_failed', error, { user_id: userId, device_id: deviceId }),
      )

      return c.json({ ok: true })
    })

  return routes
}
