import { z } from 'zod'

import { dropDeviceShareTrusts } from '@/lib/agent/devices/local-share-trust'
import { removeTeamGrant } from '@/lib/agent/devices/owner-grants'
import { revokeComputerUse } from '@/lib/agent/devices/revoked-turns'
import { listDevicesGrantedInTeam } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { getTeamMembers } from '@/lib/identity'
import { notifyComputerChanged } from '@/lib/push/computer-alerts'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

const computerParam = z.object({
  ownerUserId: z.string().trim().min(1).max(64),
  deviceId: z.string().trim().min(1).max(128),
})

/**
 * Team administrators see every computer a member joined that the team has a grant on, also those
 * of people who left, and may take one out of the team. Nothing else: they cannot use it, open a
 * shell on it or sign its agents in, and the computer and its credential stay with its owner.
 */
export function registerTeamComputerRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  const router = createRouter('/teams/:teamId', teamScoped)

  router.handle('teams.computers.list', requireTeamRole('ADMINISTRATOR'), async (c) => {
    const memberIds = new Set((await getTeamMembers(c.get('teamId'))).map((member) => member.id))
    const devices = await listDevicesGrantedInTeam(c.get('teamId'))

    return c.json({
      computers: devices.map((device) => ({
        deviceId: device.deviceId,
        ownerUserId: device.userId,
        ownerIsMember: memberIds.has(device.userId),
        label: device.label,
        platform: device.platform,
        createdAt: device.createdAt.toISOString(),
        ...(device.lastSeenAt ? { lastSeenAt: device.lastSeenAt.toISOString() } : {}),
      })),
    })
  })

  router.handle(
    'teams.computers.delete',
    requireTeamRole('ADMINISTRATOR'),
    zv('param', computerParam),
    async (c) => {
      const teamId = c.get('teamId')
      const { ownerUserId, deviceId } = c.req.valid('param')
      const device = (await listDevicesGrantedInTeam(teamId)).find(
        (found) => found.userId === ownerUserId && found.deviceId === deviceId,
      )

      if (!device) throw new AppError(404, 'device_not_found', 'Device is not available')
      const memberIds = (await getTeamMembers(teamId)).map((member) => member.id)
      const by = { actorUserId: c.get('userId'), via: 'admin_remove' as const }

      // Access goes first, so no turn can start after the ones to stop are looked up.
      await removeTeamGrant(teamId, ownerUserId, deviceId, by)
      await revokeComputerUse([device], memberIds, teamId)
      await dropDeviceShareTrusts(ownerUserId, deviceId, teamId)
      // A person who left has no one to tell; one still here hears their computer was removed.
      if (memberIds.includes(ownerUserId) && ownerUserId !== c.get('userId'))
        notifyComputerChanged([ownerUserId], {
          deviceId,
          state: 'removed',
          title: `${device.label} was removed from the team`,
          body: 'A team administrator removed this computer from the team.',
        })

      return c.json({ ok: true })
    },
  )
}
