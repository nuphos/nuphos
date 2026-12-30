import { Hono } from 'hono'
import { z } from 'zod'

import {
  deviceAccessDeps,
  deviceOwner,
  losingUse,
  memberAccess,
  requireDeviceAccess,
  requireDeviceOwner,
} from '@/lib/agent/devices/box-access'
import { setTeamUse, teamGrant, teamUse } from '@/lib/agent/devices/device-grants'
import { dropShareTrusts, listShareTrusts } from '@/lib/agent/devices/local-share-trust'
import { LOCAL_SHARE_LEVELS } from '@/lib/agent/devices/local-share-types'
import { revokeComputerUse } from '@/lib/agent/devices/revoked-turns'
import { isActiveTeamMember } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { getTeamMembers } from '@/lib/identity'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import { readTeamIdCandidate } from './team-scope'

import type { DeviceAccessDeps, DeviceAccessLevel } from '@/lib/agent/devices/box-access'
import type { LocalShareLevel } from '@/lib/agent/devices/local-share-types'
import type { AgentDevice } from '@/lib/agent/devices/store'
import type { AuthVariables } from '@/middleware/auth'

// Who may use a computer, in the shape released desktops send: any level but `off` lets them
// use it (see box-access). Only its owner changes it (#7535). Older clients set a machine Nuphos
// made at `/box/access`.

const deviceParam = z.object({ deviceId: z.string().trim().min(1).max(128) })
const shareSchema = z.object({
  level: z.enum(LOCAL_SHARE_LEVELS as [LocalShareLevel, ...LocalShareLevel[]]),
  everyone: z.boolean(),
  userIds: z.array(z.string().trim().min(1).max(64)).max(500),
  /**
   * Who a release before #7535 lets manage it. They use it like everyone else; the list only
   * decides what released apps show them. Left out, those still named keep it.
   */
  managerIds: z.array(z.string().trim().min(1).max(64)).max(500).optional(),
})
const trustParam = deviceParam.extend({ actorId: z.string().trim().min(1).max(64) })

export type DeviceShareRouteDependencies = {
  access: DeviceAccessDeps
  isMember: (userId: string, teamId: string) => Promise<boolean>
  teamMembers: (teamId: string) => Promise<{ id: string }[]>
  setUse: typeof setTeamUse
  revokeStreams: (devices: AgentDevice[], actorIds: string[], teamId: string) => Promise<void>
  listTrusts: typeof listShareTrusts
  dropTrusts: typeof dropShareTrusts
}

const defaultDependencies: DeviceShareRouteDependencies = {
  access: deviceAccessDeps,
  isMember: isActiveTeamMember,
  teamMembers: (teamId) => getTeamMembers(teamId),
  setUse: setTeamUse,
  revokeStreams: revokeComputerUse,
  listTrusts: listShareTrusts,
  dropTrusts: dropShareTrusts,
}

const OFF = { level: 'off' as const, everyone: false, userIds: [] as string[] }
const SHARE_REFUSAL = 'Only the owner of this computer can change who it is shared with.'
// Nothing caps sharing any more; released desktops still read a ceiling.
const CEILING: LocalShareLevel = 'full'

/** A use list in the shape released desktops read, with those they show as managing it. */
function shareOf(use: { everyone: boolean; userIds: string[] }, managerIds: string[]) {
  return {
    share: use.everyone || use.userIds.length > 0 ? { level: 'full' as const, ...use } : OFF,
    ceiling: CEILING,
    managerIds,
  }
}

function managersOf(device: AgentDevice, teamId: string) {
  return teamGrant(device, teamId)?.managerIds ?? []
}

export function createDeviceShareRoutes(deps: DeviceShareRouteDependencies = defaultDependencies) {
  const routes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())

  /** The caller's own computer, for the trust routes. */
  const ownComputer = async (userId: string, teamId: string | undefined, deviceId: string) => {
    if (!teamId) throw new AppError(400, 'team_required', 'Pass the teamId to share it with')
    const device = await requireDeviceAccess(userId, teamId, deviceId, 'owner', deps.access)

    if (!(await deps.isMember(userId, teamId)))
      throw new AppError(404, 'device_not_found', 'Device is not available')

    return { device, teamId }
  }
  /** A computer the caller uses, or for `owner` owns. */
  const reached = async (
    userId: string,
    teamId: string | undefined,
    deviceId: string,
    level: DeviceAccessLevel,
  ) => {
    if (!teamId) throw new AppError(400, 'team_required', 'Pass the teamId to share it with')
    const device =
      level === 'owner'
        ? await requireDeviceOwner(userId, teamId, deviceId, SHARE_REFUSAL, deps.access)
        : await requireDeviceAccess(userId, teamId, deviceId, 'use', deps.access)

    return { device, teamId }
  }

  // Whoever uses the computer sees who else does.
  routes.handle('agent.devices.share.list', zv('param', deviceParam), async (c) => {
    const { device, teamId } = await reached(
      c.get('userId'),
      readTeamIdCandidate(c),
      c.req.valid('param').deviceId,
      'use',
    )

    return c.json(shareOf(teamUse(device, teamId), managersOf(device, teamId)))
  })

  // Whoever loses access has their open streams on it closed and their answers forgotten.
  routes.handle(
    'agent.devices.share.put',
    zv('param', deviceParam),
    zv('json', shareSchema),
    async (c) => {
      const userId = c.get('userId')
      const { device, teamId } = await reached(
        userId,
        readTeamIdCandidate(c),
        c.req.valid('param').deviceId,
        'owner',
      )
      const input = c.req.valid('json')
      const memberIds = (await deps.teamMembers(teamId)).map((member) => member.id)
      const use =
        input.level === 'off'
          ? { everyone: false, userIds: [] }
          : memberAccess(
              memberIds.filter((id) => id !== deviceOwner(device)).map((id) => ({ id })),
              {
                everyone: input.everyone,
                userIds: [...input.userIds, ...(input.managerIds ?? [])],
              },
            )

      const by = { actorUserId: userId, via: 'share' as const }
      const named = (id: string) => use.everyone || use.userIds.includes(id)
      const managers = input.level === 'off' ? [] : input.managerIds?.filter(named)

      if (!(await deps.setUse(device.userId, device.deviceId, teamId, use, by, managers)))
        throw new AppError(404, 'device_not_found', 'Device is not available')
      const lost = losingUse(memberIds, device, use)

      if (lost.length) {
        await deps.revokeStreams([device], lost, teamId)
        await deps.dropTrusts(device.userId, device.deviceId, teamId, lost)
      }

      return c.json(shareOf(use, managers ?? managersOf(device, teamId).filter(named)))
    },
  )

  // Compatibility for Desktop < 0.166.0, which still polls these retired approval routes (ref #4664).
  // They always answer empty. Remove them once those desktops are gone.
  routes.handle('agent.devices.shareApprovals.list', (c) => c.json({ approvals: [] }))
  routes.handle('agent.devices.shareApprovals.mine.list', (c) => c.json({ status: null }))

  // Teammates the owner trusts on their computer, and taking that back.
  routes.handle('agent.devices.shareTrusts.list', zv('param', deviceParam), async (c) => {
    const userId = c.get('userId')
    const { device, teamId } = await ownComputer(
      userId,
      readTeamIdCandidate(c),
      c.req.valid('param').deviceId,
    )
    const trusts = await deps.listTrusts(device.userId, device.deviceId, teamId)

    return c.json({
      trusts: trusts.map((trust) => ({
        actorId: trust.actorId,
        expiresAt: trust.expiresAt?.toISOString() ?? null,
      })),
    })
  })

  routes.handle('agent.devices.shareTrusts.delete', zv('param', trustParam), async (c) => {
    const userId = c.get('userId')
    const { deviceId, actorId } = c.req.valid('param')
    const { device, teamId } = await ownComputer(userId, readTeamIdCandidate(c), deviceId)

    await deps.dropTrusts(device.userId, device.deviceId, teamId, [actorId])

    return c.json({ ok: true })
  })

  return routes.mount()
}
