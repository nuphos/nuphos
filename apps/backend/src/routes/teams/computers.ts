import { z } from 'zod'

import { revokeBoxStreams } from '@/lib/agent/devices/box-access'
import { dropDeviceShareApprovals } from '@/lib/agent/devices/local-share-store'
import { dropDeviceShareTrusts } from '@/lib/agent/devices/local-share-trust'
import { removeTeamGrant } from '@/lib/agent/devices/owner-grants'
import { listDevicesGrantedInTeam } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { getTeamMembers } from '@/lib/identity'
import { notifyComputerChanged } from '@/lib/push/computer-alerts'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'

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
  teamScoped.get('/computers', requireTeamRole('ADMINISTRATOR'), async (c) => {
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

  teamScoped.delete(
    '/computers/:ownerUserId/:deviceId',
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

      await revokeBoxStreams([device], memberIds, teamId)
      await removeTeamGrant(teamId, ownerUserId, deviceId, by)
      await dropDeviceShareApprovals(ownerUserId, deviceId, teamId)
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
