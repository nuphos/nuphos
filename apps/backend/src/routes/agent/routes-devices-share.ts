import { Hono } from 'hono'
import { z } from 'zod'

import {
  chosenManagers,
  deviceAccessDeps,
  losingUse,
  memberAccess,
  requireDeviceAccess,
  revokeBoxStreams,
  withManagers,
} from '@/lib/agent/devices/box-access'
import { setTeamUse, teamGrant, teamUse } from '@/lib/agent/devices/device-grants'
import { dropShareTrusts, listShareTrusts } from '@/lib/agent/devices/local-share-trust'
import { LOCAL_SHARE_LEVELS } from '@/lib/agent/devices/local-share-types'
import { isActiveTeamMember } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { getTeamMembers } from '@/lib/identity'
import { zv } from '@/lib/validate'

import { readTeamIdCandidate } from './team-scope'

import type { DeviceAccessDeps } from '@/lib/agent/devices/box-access'
import type { LocalShareLevel } from '@/lib/agent/devices/local-share-types'
import type { AgentDevice } from '@/lib/agent/devices/store'
import type { AuthVariables } from '@/middleware/auth'

// Who may use a person's own computer, in the shape released desktops send: any level but
// `off` lets them use it (see box-access).

const deviceParam = z.object({ deviceId: z.string().trim().min(1).max(128) })
const shareSchema = z.object({
  level: z.enum(LOCAL_SHARE_LEVELS as [LocalShareLevel, ...LocalShareLevel[]]),
  everyone: z.boolean(),
  userIds: z.array(z.string().trim().min(1).max(64)).max(500),
  /** Who manages it; only its owner may change them. Released desktops send none, keeping them. */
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
  revokeStreams: revokeBoxStreams,
  listTrusts: listShareTrusts,
  dropTrusts: dropShareTrusts,
}

const OFF = { level: 'off' as const, everyone: false, userIds: [] as string[] }
// Nothing caps sharing any more; released desktops still read a ceiling.
const CEILING: LocalShareLevel = 'full'

/** A use list in the shape released desktops read. */
function shareOf(use: { everyone: boolean; userIds: string[] }) {
  return use.everyone || use.userIds.length > 0 ? { level: 'full' as const, ...use } : OFF
}

export function createDeviceShareRoutes(deps: DeviceShareRouteDependencies = defaultDependencies) {
  const routes = new Hono<{ Variables: AuthVariables }>()

  /** The caller's own computer, for the trust routes; never a Box. */
  const ownComputer = async (userId: string, teamId: string | undefined, deviceId: string) => {
    if (!teamId) throw new AppError(400, 'team_required', 'Pass the teamId to share it with')
    const device = await requireDeviceAccess(userId, teamId, deviceId, 'owner', deps.access)

    if (device.box || !(await deps.isMember(userId, teamId)))
      throw new AppError(404, 'device_not_found', 'Device is not available')

    return { device, teamId }
  }
  /** A person's computer the caller manages; a Box's access has its own route. */
  const managed = async (userId: string, teamId: string | undefined, deviceId: string) => {
    if (!teamId) throw new AppError(400, 'team_required', 'Pass the teamId to share it with')
    const device = await requireDeviceAccess(userId, teamId, deviceId, 'manage', deps.access)

    if (device.box) throw new AppError(404, 'device_not_found', 'Device is not available')

    return { device, teamId }
  }

  routes.get('/devices/:deviceId/share', zv('param', deviceParam), async (c) => {
    const { device, teamId } = await managed(
      c.get('userId'),
      readTeamIdCandidate(c),
      c.req.valid('param').deviceId,
    )

    const managerIds = teamGrant(device, teamId)?.managerIds ?? []

    return c.json({ share: shareOf(teamUse(device, teamId)), ceiling: CEILING, managerIds })
  })

  // Whoever loses access has their open streams on it closed and their answers forgotten.
  routes.put(
    '/devices/:deviceId/share',
    zv('param', deviceParam),
    zv('json', shareSchema),
    async (c) => {
      const userId = c.get('userId')
      const { device, teamId } = await managed(
        userId,
        readTeamIdCandidate(c),
        c.req.valid('param').deviceId,
      )
      const input = c.req.valid('json')
      const memberIds = (await deps.teamMembers(teamId)).map((member) => member.id)
      const ask =
        input.level === 'off'
          ? { everyone: false, userIds: [] }
          : memberAccess(
              memberIds.filter((id) => id !== device.userId).map((id) => ({ id })),
              input,
            )
      const managers = chosenManagers(device, { userId, teamId }, memberIds, input, ask)
      const use = withManagers(ask, managers.ids)

      const by = { actorUserId: userId, via: 'share' as const }

      if (!(await deps.setUse(device.userId, device.deviceId, teamId, use, by, managers)))
        throw new AppError(404, 'device_not_found', 'Device is not available')
      const lost = losingUse(memberIds, device, teamId, use, managers.ids)

      if (lost.length) {
        await deps.revokeStreams([device], lost, teamId)
        await deps.dropTrusts(device.userId, device.deviceId, teamId, lost)
      }

      return c.json({ share: shareOf(use), ceiling: CEILING, managerIds: managers.ids })
    },
  )

  // Compatibility for Desktop < 0.166.0, which still polls these retired approval routes (ref #4664).
  // They always answer empty. Remove them once those desktops are gone.
  routes.get('/devices/share-approvals', (c) => c.json({ approvals: [] }))
  routes.get('/devices/share-approvals/mine', (c) => c.json({ status: null }))

  // Teammates the owner trusts on their computer, and taking that back.
  routes.get('/devices/:deviceId/share-trusts', zv('param', deviceParam), async (c) => {
    const userId = c.get('userId')
    const { device, teamId } = await ownComputer(
      userId,
      readTeamIdCandidate(c),
      c.req.valid('param').deviceId,
    )
    const trusts = await deps.listTrusts(userId, device.deviceId, teamId)

    return c.json({
      trusts: trusts.map((trust) => ({
        actorId: trust.actorId,
        expiresAt: trust.expiresAt?.toISOString() ?? null,
      })),
    })
  })

  routes.delete('/devices/:deviceId/share-trusts/:actorId', zv('param', trustParam), async (c) => {
    const userId = c.get('userId')
    const { deviceId, actorId } = c.req.valid('param')
    const { device, teamId } = await ownComputer(userId, readTeamIdCandidate(c), deviceId)

    await deps.dropTrusts(userId, device.deviceId, teamId, [actorId])

    return c.json({ ok: true })
  })

  return routes
}
