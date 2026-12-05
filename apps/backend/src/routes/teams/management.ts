import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { deleteTeamBoxes } from '@/lib/agent/devices/box-delete'
import { listTeamBoxes } from '@/lib/agent/devices/store'
import { revokeDepartedMember } from '@/lib/byos/departing-member'
import { OPENAB_PROVIDERS } from '@/lib/claude-code-preview/runtime-provider'
import { extractEmailDomain, hasPublicEmailDomain, isPublicEmailDomain } from '@/lib/email-domains'
import { AppError } from '@/lib/errors'
import {
  deleteTeam,
  getTeamMembers,
  leaveTeam,
  removeUserFromTeam,
  setTeamAgentRuntime,
  setTeamAllowedEmailDomains,
  setTeamBlockedCodexModels,
  transferTeamOwnership,
  updateTeam,
  updateTeamMemberRole,
} from '@/lib/identity'
import { setTeamAvatar } from '@/lib/identity/avatar-upload'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { avatarBodyLimit } from '@/routes/auth'

import type { NuphosTeam } from '@/lib/identity/types'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { Context, Hono } from 'hono'

const updateTeamSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    // Older Desktop builds resend the icon URL they loaded. The icon is set
    // by uploading it to /avatar, so the field is accepted and ignored.
    avatarUrl: z.string().optional(),
  })
  .strict()

const updateTeamMemberRoleSchema = z
  .object({
    role: z.enum(['ADMINISTRATOR', 'EDITOR', 'VIEWER']),
  })
  .strict()

const transferOwnershipSchema = z
  .object({
    userId: z.string().refine((value) => ObjectId.isValid(value), 'Invalid userId'),
  })
  .strict()

const updateEmailDomainDiscoverySchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict()

const updateAgentRuntimeSchema = z
  .object({
    runtime: z.enum(OPENAB_PROVIDERS),
  })
  .strict()

const updateBlockedCodexModelsSchema = z
  .object({
    models: z.array(z.string().trim().min(1).max(500)).max(500),
  })
  .strict()

/** The team as its routes return it, or a 404 when the update found no team. */
export function teamJson(c: Context<{ Variables: TeamAuthVariables }>, team: NuphosTeam | null) {
  if (!team) throw new AppError(404, 'team_not_found', 'Team not found')
  const isOwner = team.ownerID === c.get('userId')
  const viewerEmailDomainPublic = hasPublicEmailDomain(c.get('userEmail'))

  return c.json({ ...team, isOwner, role: c.get('teamRole'), viewerEmailDomainPublic })
}

export function registerTeamManagementRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  teamScoped.get('/', (c) => teamJson(c, c.get('team')))

  teamScoped.patch(
    '/',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    zv('json', updateTeamSchema),
    async (c) => {
      const { name } = c.req.valid('json')
      const team = await updateTeam(c.get('teamId'), c.get('userId'), { name })

      return teamJson(c, team)
    },
  )

  teamScoped.put(
    '/avatar',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    avatarBodyLimit,
    async (c) => {
      const team = await setTeamAvatar(c.get('teamId'), new Uint8Array(await c.req.arrayBuffer()))

      return teamJson(c, team)
    },
  )

  teamScoped.delete('/avatar', requireTeamRole('ADMINISTRATOR', 'EDITOR'), async (c) => {
    const team = await setTeamAvatar(c.get('teamId'), null)

    return teamJson(c, team)
  })

  teamScoped.put(
    '/agent-runtime',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', updateAgentRuntimeSchema),
    async (c) => {
      const { runtime } = c.req.valid('json')
      const team = await setTeamAgentRuntime(c.get('teamId'), runtime)

      return teamJson(c, team)
    },
  )

  teamScoped.put(
    '/blocked-codex-models',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', updateBlockedCodexModelsSchema),
    async (c) => {
      const { models } = c.req.valid('json')

      return teamJson(c, await setTeamBlockedCodexModels(c.get('teamId'), models))
    },
  )

  teamScoped.put(
    '/allowed-email-domains',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', updateEmailDomainDiscoverySchema),
    async (c) => {
      const { enabled } = c.req.valid('json')
      // The joinable domain is always the acting admin's own email domain —
      // never free-form — so a workspace can only open itself to a domain one
      // of its admins verifiably belongs to.
      let domains: string[] = []

      if (enabled) {
        const domain = extractEmailDomain(c.get('userEmail'))

        if (!domain) {
          throw new AppError(400, 'invalid_domain', 'Your account email has no usable domain')
        }
        if (isPublicEmailDomain(domain)) {
          throw new AppError(
            400,
            'public_domain_not_allowed',
            `${domain} is a public email provider and cannot be used for workspace discovery`,
          )
        }
        domains = [domain]
      }
      const team = await setTeamAllowedEmailDomains(c.get('teamId'), domains)

      return teamJson(c, team)
    },
  )

  teamScoped.get('/members', async (c) => {
    const includeRemoved = c.req.query('includeRemoved') === 'true'
    const members = await getTeamMembers(c.get('teamId'), { includeRemoved })

    return c.json({ members })
  })

  teamScoped.get('/members/:memberId', async (c) => {
    const includeRemoved = c.req.query('includeRemoved') === 'true'
    const members = await getTeamMembers(c.get('teamId'), { includeRemoved })
    const matches = members.filter((candidate) => candidate.id === c.req.param('memberId'))
    const member = matches.find((candidate) => !candidate.removedAt) ?? matches.at(-1)

    if (!member) throw new AppError(404, 'member_not_found', 'Team member not found')

    return c.json({ member })
  })

  teamScoped.patch(
    '/members/:memberId',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', updateTeamMemberRoleSchema),
    async (c) => {
      const memberId = c.req.param('memberId')

      if (!ObjectId.isValid(memberId)) {
        throw new AppError(400, 'invalid_id', `Invalid memberId: ${memberId}`)
      }

      const { role } = c.req.valid('json')
      const result = await updateTeamMemberRole(c.get('teamId'), memberId, role, c.get('userId'))

      // A team role confers nothing on a computer (#1391): only its access list does, so a role
      // change leaves what the person has open on the team's computers alone.
      if (result.kind === 'updated') return c.json({ member: result.member })
      if (result.kind === 'team_not_found' || result.kind === 'member_not_found') {
        throw new AppError(404, 'member_not_found', 'Member not found')
      }
      if (result.kind === 'owner') {
        throw new AppError(409, 'cannot_change_owner_role', 'The team owner role cannot be changed')
      }
      if (result.kind === 'self') {
        throw new AppError(409, 'cannot_change_self_role', 'You cannot change your own role')
      }
      if (result.kind === 'forbidden') {
        throw new AppError(403, 'forbidden', 'Requires team administrator')
      }
      throw new AppError(409, 'cannot_remove_last_admin', 'The last team admin cannot be demoted')
    },
  )

  teamScoped.delete('/members/:memberId', requireTeamRole('ADMINISTRATOR'), async (c) => {
    const memberId = c.req.param('memberId')

    if (!ObjectId.isValid(memberId)) {
      throw new AppError(400, 'invalid_id', `Invalid memberId: ${memberId}`)
    }

    const result = await removeUserFromTeam(c.get('teamId'), memberId, c.get('userId'))

    if (result === 'removed') {
      await revokeDepartedMember(c.get('teamId'), memberId, {
        actorUserId: c.get('userId'),
        via: 'team_removal',
      })

      return c.body(null, 204)
    }
    if (result === 'team_not_found' || result === 'member_not_found') {
      throw new AppError(404, 'member_not_found', 'Member not found')
    }
    if (result === 'owner') {
      throw new AppError(409, 'cannot_remove_owner', 'The team owner cannot be removed')
    }
    if (result === 'self') {
      throw new AppError(409, 'cannot_remove_self', 'You cannot remove yourself from the team')
    }
    if (result === 'forbidden') {
      throw new AppError(403, 'forbidden', 'Requires team administrator')
    }
    throw new AppError(409, 'cannot_remove_last_admin', 'The last team admin cannot be removed')
  })

  // Disband the whole team. Owner-only (enforced inside deleteTeam); the
  // ADMINISTRATOR gate just rejects non-admins early with a clean 403.
  teamScoped.delete('/', requireTeamRole('ADMINISTRATOR'), async (c) => {
    const boxes = await listTeamBoxes(c.get('teamId'))
    const result = await deleteTeam(c.get('teamId'), c.get('userId'))

    if (result === 'deleted') {
      await deleteTeamBoxes(c.get('teamId'), boxes)

      return c.body(null, 204)
    }
    if (result === 'team_not_found') {
      throw new AppError(404, 'team_not_found', 'Team not found')
    }
    throw new AppError(403, 'forbidden', 'Only the team owner can delete the team')
  })

  // Owner-only (enforced inside transferTeamOwnership); the role gate rejects non-admins early.
  teamScoped.post(
    '/transfer-ownership',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', transferOwnershipSchema),
    async (c) => {
      const { userId } = c.req.valid('json')
      const result = await transferTeamOwnership(c.get('teamId'), userId, c.get('userId'))

      if (result === 'transferred') return c.body(null, 204)
      if (result === 'team_not_found') {
        throw new AppError(404, 'team_not_found', 'Team not found')
      }
      if (result === 'member_not_found') {
        throw new AppError(404, 'member_not_found', 'Member not found')
      }
      if (result === 'self') {
        throw new AppError(409, 'already_owner', 'You already own this team')
      }
      throw new AppError(403, 'forbidden', 'Only the team owner can transfer ownership')
    },
  )

  // Self-leave: any member removes their own membership. No role gate — the
  // owner and last-admin guards live inside leaveTeam.
  teamScoped.post('/leave', async (c) => {
    const result = await leaveTeam(c.get('teamId'), c.get('userId'))

    if (result === 'left') {
      await revokeDepartedMember(c.get('teamId'), c.get('userId'), {
        actorUserId: c.get('userId'),
        via: 'team_leave',
      })

      return c.body(null, 204)
    }
    if (result === 'team_not_found' || result === 'member_not_found') {
      throw new AppError(404, 'team_not_found', 'Team not found')
    }
    if (result === 'owner') {
      throw new AppError(
        409,
        'cannot_leave_as_owner',
        'The team owner cannot leave; delete the team or transfer ownership first',
      )
    }
    throw new AppError(
      409,
      'cannot_leave_as_last_admin',
      'The last team admin cannot leave the team',
    )
  })
}
