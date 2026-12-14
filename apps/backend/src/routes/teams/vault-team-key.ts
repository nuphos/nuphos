import { z } from 'zod'

import { zv } from '@/lib/validate'
import {
  MAX_TEAM_KEY_VERSIONS,
  MAX_TEAM_RECIPIENTS,
  approveTeamRecipient,
  getTeamKey,
  removeTeamRecipient,
  requestTeamKey,
  rotateTeamKey,
} from '@/lib/vault-team'
import { requireTeamRole } from '@/middleware/auth'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

// A wrapped 32-byte key, as a Vault item key: HPKE encapsulated key, ciphertext and tag.
const wrapped = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
const version = z.number().int().min(1).max(MAX_TEAM_KEY_VERSIONS)

/** The team key (#7143): ciphertext only; a device wraps and unwraps it. */
export function registerVaultTeamKeyRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  teamScoped.get('/vault/team-key', async (c) =>
    c.json(await getTeamKey(c.get('teamId'), c.get('userId'))),
  )

  teamScoped.post(
    '/vault/team-key/recipients',
    zv('json', z.object({ deviceId: z.string().uuid() })),
    async (c) =>
      c.json(
        {
          recipient: await requestTeamKey(
            c.get('teamId'),
            c.get('userId'),
            c.req.valid('json').deviceId,
          ),
        },
        201,
      ),
  )

  teamScoped.post(
    '/vault/team-key/recipients/:id/approve',
    requireTeamRole('ADMINISTRATOR'),
    zv(
      'json',
      z.object({
        wraps: z.array(z.object({ version, wrapped })).min(1).max(MAX_TEAM_KEY_VERSIONS),
      }),
    ),
    async (c) =>
      c.json({
        recipient: await approveTeamRecipient(
          c.get('teamId'),
          c.get('userId'),
          c.req.param('id'),
          c.req.valid('json').wraps,
        ),
      }),
  )

  teamScoped.delete('/vault/team-key/recipients/:id', async (c) => {
    await removeTeamRecipient(
      c.get('teamId'),
      c.get('userId'),
      c.get('teamRole') === 'ADMINISTRATOR',
      c.req.param('id'),
    )

    return c.body(null, 204)
  })

  teamScoped.post(
    '/vault/team-key/versions',
    zv(
      'json',
      z.object({
        version,
        wraps: z
          .array(z.object({ recipientId: z.string().uuid(), wrapped }))
          .min(1)
          .max(MAX_TEAM_RECIPIENTS),
      }),
    ),
    async (c) => {
      const { version: next, wraps } = c.req.valid('json')

      return c.json(
        await rotateTeamKey(
          c.get('teamId'),
          c.get('userId'),
          c.get('teamRole') === 'ADMINISTRATOR',
          next,
          wraps,
        ),
        201,
      )
    },
  )
}
