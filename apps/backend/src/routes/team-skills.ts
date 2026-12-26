import { Hono } from 'hono'
import { z } from 'zod'

import { installGithubSkills, previewGithubSkills } from '@/lib/agent/skill-store/github/install'
import { getSkillOriginDTO } from '@/lib/agent/skill-store/github/origin'
import { checkGithubSkillUpdates, updateGithubSkills } from '@/lib/agent/skill-store/github/updates'
import {
  deleteSkillByName,
  deleteSkillObject,
  getSkillManifest,
  getSkillMetadata,
  getSkillMutationHistory,
  getSkillObject,
  listSkillObjects,
  MAX_SKILL_UPLOAD_BYTES,
  personalSkillsScope,
  promoteSkill,
  putSkillObject,
  teamSkillsScope,
} from '@/lib/agent/skill-store/service'
import { skillUploadBodyLimit } from '@/lib/agent/skill-store/upload-body-limit'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { NuphosTeamRole } from '@/lib/identity'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { Context, MiddlewareHandler } from 'hono'

type TeamSkillsVariables = TeamAuthVariables & { requestId?: string }

const router = createRouter('/teams/:teamId/skills', new Hono<{ Variables: TeamSkillsVariables }>())

const objectKeyQuerySchema = z.object({
  key: z.string().trim().min(1),
})

const skillNameQuerySchema = z.object({
  name: z.string().trim().min(1),
})

const skillHistoryQuerySchema = skillNameQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(250).default(100),
})

const githubSourceSchema = z.object({
  source: z.string().trim().min(1).max(500),
})

const githubInstallSchema = githubSourceSchema.extend({
  commitSha: z.string().regex(/^[0-9a-f]{40}$/),
  names: z.array(z.string().trim().min(1)).min(1).max(50),
})

const githubUpdateSchema = z.object({
  names: z.array(z.string().trim().min(1)).min(1).max(50),
  overwriteEdited: z.array(z.string().trim().min(1)).max(50).default([]),
  /** The latest commit the member reviewed for each named skill. */
  commits: z.record(z.string().regex(/^[0-9a-f]{40}$/)),
})

type SkillsContext = Context<{ Variables: TeamSkillsVariables }>

// `?scope=personal` addresses the caller's own skills in this team; anything
// else is the team store.
function isPersonal(c: SkillsContext): boolean {
  const scope = c.req.query('scope')

  if (scope !== undefined && scope !== 'team' && scope !== 'personal') {
    throw new AppError(400, 'invalid_input', 'scope must be team or personal')
  }

  return scope === 'personal'
}

function resolveScope(c: SkillsContext): string {
  const teamId = parseObjectId(c.get('teamId'), 'teamId').toHexString()

  return isPersonal(c)
    ? personalSkillsScope(teamId, parseObjectId(c.get('userId'), 'userId').toHexString())
    : teamSkillsScope(teamId)
}

/** Team skills are role-gated; a member's own personal skills are theirs to change. */
function requireTeamSkillRole(
  ...allowed: NuphosTeamRole[]
): MiddlewareHandler<{ Variables: TeamSkillsVariables }> {
  const teamGate = requireTeamRole(...allowed)

  return (c, next) => (isPersonal(c) ? next() : teamGate(c, next))
}

function mutationContext(c: {
  get: {
    (key: 'userId'): string
    (key: 'requestId'): string | undefined
  }
}) {
  const requestId = c.get('requestId')

  return {
    mutationId: requestId,
    actor: {
      userId: c.get('userId'),
      source: 'desktop' as const,
      requestId,
    },
  }
}

router.handle('teams.skills.manifest.list', async (c) => {
  const manifest = await getSkillManifest(resolveScope(c))

  return c.json(manifest)
})

router.handle('teams.skills.objects.list', async (c) => {
  const listing = await listSkillObjects(resolveScope(c))

  return c.json(listing)
})

router.handle('teams.skills.object.list', zv('query', objectKeyQuerySchema), async (c) => {
  const { key } = c.req.valid('query')
  const detail = await getSkillObject(resolveScope(c), key)

  return c.json(detail)
})

router.handle('teams.skills.history.list', zv('query', skillHistoryQuerySchema), async (c) => {
  const { name, limit } = c.req.valid('query')
  const scope = resolveScope(c)
  const [metadata, events, origin] = await Promise.all([
    getSkillMetadata(scope, name),
    getSkillMutationHistory(scope, name, limit),
    getSkillOriginDTO(scope, name),
  ])

  return c.json({ scope, name, metadata, events, origin })
})

router.handle(
  'teams.skills.object.create',
  requireTeamSkillRole('ADMINISTRATOR', 'EDITOR'),
  skillUploadBodyLimit,
  async (c) => {
    const body = await c.req.parseBody()
    const keyField = body.key
    const fileField = body.file

    if (typeof keyField !== 'string' || !keyField.trim()) {
      throw new AppError(400, 'invalid_input', 'key is required')
    }
    if (!(fileField instanceof File)) {
      throw new AppError(400, 'invalid_input', 'file is required')
    }
    if (fileField.size > MAX_SKILL_UPLOAD_BYTES) {
      throw new AppError(
        413,
        'skill_upload_too_large',
        `Upload exceeds ${String(MAX_SKILL_UPLOAD_BYTES)} bytes`,
      )
    }

    const bytes = Buffer.from(await fileField.arrayBuffer())
    const saved = await putSkillObject(
      resolveScope(c),
      keyField,
      bytes,
      fileField.type || null,
      mutationContext(c),
    )

    return c.json(saved, 201)
  },
)

router.handle(
  'teams.skills.object.delete',
  requireTeamSkillRole('ADMINISTRATOR'),
  zv('query', objectKeyQuerySchema),
  async (c) => {
    const { key } = c.req.valid('query')

    await deleteSkillObject(resolveScope(c), key, mutationContext(c))

    return c.body(null, 204)
  },
)

router.handle(
  'teams.skills.skill.delete',
  requireTeamSkillRole('ADMINISTRATOR'),
  zv('query', skillNameQuerySchema),
  async (c) => {
    const { name } = c.req.valid('query')
    const result = await deleteSkillByName(resolveScope(c), name, mutationContext(c))

    return c.json(result)
  },
)

/** Lists the skills a public GitHub repository offers; it downloads, so it is gated like a write. */
router.handle(
  'teams.skills.github.preview.create',
  requireTeamSkillRole('ADMINISTRATOR', 'EDITOR'),
  zv('json', githubSourceSchema),
  async (c) => {
    const { source } = c.req.valid('json')

    return c.json(await previewGithubSkills(resolveScope(c), source))
  },
)

router.handle(
  'teams.skills.github.install.create',
  requireTeamSkillRole('ADMINISTRATOR', 'EDITOR'),
  zv('json', githubInstallSchema),
  async (c) => {
    const input = c.req.valid('json')
    const context = mutationContext(c)
    const installed = await installGithubSkills(resolveScope(c), input, {
      ...context,
      actor: { ...context.actor, source: 'import' },
    })

    return c.json({ installed }, 201)
  },
)

/** Compares every skill installed from GitHub with its source; downloads, so gated like a write. */
router.handle(
  'teams.skills.github.updates.create',
  requireTeamSkillRole('ADMINISTRATOR', 'EDITOR'),
  async (c) => c.json({ updates: await checkGithubSkillUpdates(resolveScope(c)) }),
)

router.handle(
  'teams.skills.github.update.create',
  requireTeamSkillRole('ADMINISTRATOR', 'EDITOR'),
  zv('json', githubUpdateSchema),
  async (c) => {
    const context = mutationContext(c)
    const updated = await updateGithubSkills(resolveScope(c), c.req.valid('json'), {
      ...context,
      actor: { ...context.actor, source: 'import' },
    })

    return c.json({ updated })
  },
)

/** Move one of the caller's personal skills into the team store. */
router.handle(
  'teams.skills.promote.create',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
  zv('query', skillNameQuerySchema),
  async (c) => {
    const { name } = c.req.valid('query')
    const teamId = parseObjectId(c.get('teamId'), 'teamId').toHexString()
    const userId = parseObjectId(c.get('userId'), 'userId').toHexString()
    const objects = await promoteSkill(
      personalSkillsScope(teamId, userId),
      teamSkillsScope(teamId),
      name,
      mutationContext(c),
    )

    return c.json({ scope: teamSkillsScope(teamId), name, objects })
  },
)

export const teamSkillsRoutes = router.mount()
