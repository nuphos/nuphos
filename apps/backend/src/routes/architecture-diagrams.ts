import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { architectureDiagrams } from '@/models'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { ArchitectureDiagram } from '@/models'

const router = createRouter(
  '/teams/:teamId/architecture-diagrams',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// Optional fields use .nullish() (accept null AND undefined): the MongoDB driver
// can persist an absent (undefined) field as null, so agent-written data that
// round-trips back through the desktop's autosave arrives with explicit nulls.
const diagramNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.string().nullish(),
  position: z.object({ x: z.number(), y: z.number() }),
  size: z.object({ width: z.number(), height: z.number() }).nullish(),
  url: z.string().nullish(),
})

const diagramEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  label: z.string().nullish(),
  offset: z.number().nullish(),
})

const nodeStyleSchema = z.object({
  hidden: z.boolean().nullish(),
  color: z.string().nullish(),
})

const diagramViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  edges: z.array(diagramEdgeSchema),
  nodeStyles: z.record(nodeStyleSchema).nullish(),
})

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
})

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    nodes: z.array(diagramNodeSchema).optional(),
    views: z.array(diagramViewSchema).optional(),
  })
  .strict()

// The `updatedAt` the caller last read: a diagram saved since then is not
// replaced. In the query so that an older backend ignores it, and optional so
// that an older client can still save.
export const updateQuerySchema = z.object({ updatedAt: z.string().datetime().optional() })

function serializeDiagram(doc: ArchitectureDiagram) {
  return {
    id: doc._id.toHexString(),
    teamId: doc.teamId.toHexString(),
    name: doc.name,
    nodes: doc.nodes,
    views: doc.views,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  }
}

router.handle('teams.architectureDiagrams.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const docs = await architectureDiagrams().find({ teamId }).sort({ updatedAt: -1 }).toArray()

  return c.json({
    diagrams: docs.map((doc) => ({
      id: doc._id.toHexString(),
      name: doc.name,
      nodeCount: doc.nodes.length,
      viewCount: doc.views.length,
      updatedAt: doc.updatedAt.toISOString(),
    })),
  })
})

router.handle(
  'teams.architectureDiagrams.create',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
  zv('json', createSchema),
  async (c) => {
    const { name } = c.req.valid('json')
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const now = new Date()
    const doc: ArchitectureDiagram = {
      _id: new ObjectId(),
      teamId,
      name,
      nodes: [],
      views: [{ id: new ObjectId().toHexString(), name: 'Structure', edges: [] }],
      createdAt: now,
      updatedAt: now,
    }

    await architectureDiagrams().insertOne(doc)

    return c.json(serializeDiagram(doc), 201)
  },
)

router.handle('teams.architectureDiagrams.get', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const diagramId = parseObjectId(c.req.param('diagramId'), 'diagramId')
  const doc = await architectureDiagrams().findOne({ _id: diagramId, teamId })

  if (!doc) {
    throw new AppError(404, 'diagram_not_found', `Diagram ${c.req.param('diagramId')} not found`)
  }

  return c.json(serializeDiagram(doc))
})

router.handle(
  'teams.architectureDiagrams.put',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
  zv('json', updateSchema),
  zv('query', updateQuerySchema),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const diagramId = parseObjectId(c.req.param('diagramId'), 'diagramId')
    const input = c.req.valid('json')

    const set: Partial<ArchitectureDiagram> = { updatedAt: new Date() }

    if (input.name !== undefined) set.name = input.name
    // Validated shapes match at runtime; the casts only drop the `| null` that
    // .nullish() adds to optional fields (see schema note above).
    if (input.nodes !== undefined) set.nodes = input.nodes as ArchitectureDiagram['nodes']
    if (input.views !== undefined) set.views = input.views as ArchitectureDiagram['views']

    const { updatedAt } = c.req.valid('query')
    const lock = updatedAt === undefined ? {} : { updatedAt: new Date(updatedAt) }
    const doc = await architectureDiagrams().findOneAndUpdate(
      { _id: diagramId, teamId, ...lock },
      { $set: set },
      { returnDocument: 'after' },
    )

    if (doc) return c.json(serializeDiagram(doc))
    if (!(await architectureDiagrams().countDocuments({ _id: diagramId, teamId }, { limit: 1 }))) {
      throw new AppError(404, 'diagram_not_found', `Diagram ${c.req.param('diagramId')} not found`)
    }
    throw new AppError(
      409,
      'diagram_conflict',
      'The diagram changed since you read it; GET it again and reapply your change',
    )
  },
)

router.handle(
  'teams.architectureDiagrams.delete',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const diagramId = parseObjectId(c.req.param('diagramId'), 'diagramId')
    const result = await architectureDiagrams().deleteOne({ _id: diagramId, teamId })

    if (result.deletedCount === 0) {
      throw new AppError(404, 'diagram_not_found', `Diagram ${c.req.param('diagramId')} not found`)
    }

    return c.body(null, 204)
  },
)

export const architectureDiagramsRoutes = router.mount()
