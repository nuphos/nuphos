import { z } from 'zod'

import { zv } from '@/lib/validate'
import {
  approveTeamRecipient,
  getTeamKey,
  removeTeamRecipient,
  requestTeamKey,
  rotateTeamKey,
} from '@/lib/vault-team'
import {
  approvedWithCode,
  backupStatus,
  getTeamRecovery,
  setTeamRecovery,
  verifyTeamRecovery,
} from '@/lib/vault-team-recovery'
import { MAX_TEAM_KEY_VERSIONS, MAX_TEAM_RECIPIENTS } from '@/lib/vault-team-store'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

const base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/)
// A wrapped 32-byte key, as a Vault item key: HPKE encapsulated key, ciphertext and tag.
const wrapped = base64.min(1).max(256)
const bytes = (n: number) =>
  base64.length(Math.ceil(n / 3) * 4).refine((v) => Buffer.from(v, 'base64').length === n)
// The X25519 and Ed25519 public keys a device derives from the recovery code, and a signature.
const publicKey = bytes(32)
const signature = bytes(64)
// What a device makes with the team key for others to check (#7143). Older apps send none.
const proof = bytes(32)
const proofs = z.object({ holder: proof, confirm: proof }).optional()
const version = z.number().int().min(1).max(MAX_TEAM_KEY_VERSIONS)
const everyVersion = z.array(z.object({ version, wrapped })).min(1).max(MAX_TEAM_KEY_VERSIONS)

/** The team key (#7143): ciphertext only; a device wraps and unwraps it. */
export function registerVaultTeamKeyRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  const router = createRouter('/teams/:teamId', teamScoped)

  router.handle('teams.vault.teamKey.list', async (c) =>
    c.json({
      ...(await getTeamKey(c.get('teamId'), c.get('userId'))),
      backup: await backupStatus(c.get('teamId')),
    }),
  )

  // The recovery code (#7144): made and shown only on an administrator's device.
  router.handle('teams.vault.teamKey.recovery.list', requireTeamRole('ADMINISTRATOR'), async (c) =>
    c.json({ recovery: await getTeamRecovery(c.get('teamId')) }),
  )

  router.handle(
    'teams.vault.teamKey.recovery.put',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', z.object({ publicKey, signingKey: publicKey, wraps: everyVersion, proofs })),
    async (c) => {
      const body = c.req.valid('json')

      await setTeamRecovery(
        c.get('teamId'),
        c.get('userId'),
        body.publicKey,
        body.signingKey,
        body.wraps,
        body.proofs,
      )

      return c.json({ recovery: await getTeamRecovery(c.get('teamId')) })
    },
  )

  router.handle(
    'teams.vault.teamKey.recovery.verify.create',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', z.object({ signature })),
    async (c) => {
      await verifyTeamRecovery(c.get('teamId'), c.get('userId'), c.req.valid('json').signature)

      return c.json({ backup: await backupStatus(c.get('teamId')) })
    },
  )

  router.handle(
    'teams.vault.teamKey.recipients.create',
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

  router.handle(
    'teams.vault.teamKey.recipients.approve.create',
    requireTeamRole('ADMINISTRATOR'),
    // `recoverySignature`: an administrator with no device left approves their own new one.
    zv('json', z.object({ wraps: everyVersion, recoverySignature: signature.optional(), proofs })),
    async (c) => {
      const { wraps, recoverySignature, proofs } = c.req.valid('json')
      const [teamId, userId] = [c.get('teamId'), c.get('userId')]
      const withCode =
        recoverySignature === undefined
          ? undefined
          : approvedWithCode(teamId, userId, recoverySignature)

      return c.json({
        recipient: await approveTeamRecipient(
          teamId,
          userId,
          c.req.param('id'),
          wraps,
          withCode,
          proofs,
        ),
      })
    },
  )

  router.handle('teams.vault.teamKey.recipients.delete', async (c) => {
    await removeTeamRecipient(
      c.get('teamId'),
      c.get('userId'),
      c.get('teamRole') === 'ADMINISTRATOR',
      c.req.param('id'),
    )

    return c.body(null, 204)
  })

  router.handle(
    'teams.vault.teamKey.versions.create',
    zv(
      'json',
      z
        .object({
          version,
          wraps: z
            .array(z.object({ recipientId: z.string().uuid(), wrapped, holder: proof.optional() }))
            .min(1)
            .max(MAX_TEAM_RECIPIENTS),
          link: proof.optional(),
          waiting: z.array(z.string().uuid()).max(MAX_TEAM_RECIPIENTS).optional(),
        })
        .refine((v) => v.wraps.every((w) => Boolean(w.holder) === Boolean(v.link)), {
          message: 'Send a link together with a holder value for each recipient',
        }),
    ),
    async (c) => {
      const { version: next, wraps, link, waiting } = c.req.valid('json')

      return c.json(
        await rotateTeamKey(
          c.get('teamId'),
          c.get('userId'),
          c.get('teamRole') === 'ADMINISTRATOR',
          next,
          wraps,
          { link, waiting },
        ),
        201,
      )
    },
  )
}
