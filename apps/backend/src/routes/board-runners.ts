import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { MAX_ITEMS } from '@/lib/agent/board-item-schema'
import { startBoardRunner } from '@/lib/agent/board-runners'
import { canEditBoard } from '@/lib/boards/visibility'
import { nextScheduledRefresh } from '@/lib/dashboards/refresh-cadence'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { boards } from '@/models/boards'
import { normalizeCredentialSelection } from '@/routes/agent/team-scope'
import { cadenceSchema } from '@/routes/dashboards/dashboards'
import { assertNoEmbeddedKey } from '@/routes/dashboards/panel-code'
import { panelCredentialAccess } from '@/routes/dashboards/panels'

import { boardFilter, boardNotFound, checkBoard, loadBoard } from './board-access'

import type { NuphosTeamRole } from '@/lib/identity/types'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { BoardRunner } from '@/models/boards'
import type { Context } from 'hono'

export const MAX_RUNNERS = 20

const WRITE_ROLES: NuphosTeamRole[] = ['ADMINISTRATOR', 'EDITOR']

const createRunnerSchema = z
  .object({
    code: z.string().min(1).max(200_000),
    cadence: cadenceSchema.nullable().optional(),
    credentialAccess: z.record(z.unknown()).optional(),
  })
  .strict()
const updateRunnerSchema = createRunnerSchema
  .extend({
    /** null restores the default: what a new conversation starts with. */
    credentialAccess: z.record(z.unknown()).nullable().optional(),
  })
  .partial()
  .refine((input) => Object.keys(input).length > 0)

type RunnerContext = Context<{ Variables: TeamAuthVariables }>

export const boardRunnersRoutes = new Hono<{ Variables: TeamAuthVariables }>()

function runnerId(c: RunnerContext) {
  return parseObjectId(c.req.param('runnerId') ?? '', 'runnerId').toHexString()
}

function runnerNotFound() {
  return new AppError(404, 'board_runner_not_found', 'Board runner not found')
}

function serialize(runner: BoardRunner, showCode: boolean) {
  return {
    id: runner.id,
    // A script can name accounts and endpoints; members who cannot edit it do not see it.
    code: showCode ? runner.code : '',
    cadence: runner.cadence,
    credentialAccess: runner.credentialAccess
      ? normalizeCredentialSelection(runner.credentialAccess)
      : null,
    authoredBy: runner.authoredBy,
    nextRunAt: runner.nextRunAt ?? null,
    running: Boolean(runner.runningUntil && runner.runningUntil > new Date()),
    createdAt: runner.createdAt,
    updatedAt: runner.updatedAt,
  }
}

/** A board's runners, once `need` is allowed, and whether the caller may see their scripts. */
async function loadRunners(c: RunnerContext, need: 'read' | 'edit' = 'read') {
  const { board, viewer, inTeam } = await loadBoard(c, need)

  return { runners: board.runners ?? [], canEdit: canEditBoard(board, viewer, inTeam) }
}

async function loadRunner(c: RunnerContext, need: 'read' | 'edit' = 'read') {
  const id = runnerId(c)
  const { runners, canEdit } = await loadRunners(c, need)
  const runner = runners.find((entry) => entry.id === id)

  if (!runner) throw runnerNotFound()

  return { runner, canEdit }
}

/**
 * A runner's script runs with its author's access, so managing one takes a team
 * write role on top of editing the board, as a Dashboard panel's script does.
 */
async function checkRunnerAccess(c: RunnerContext) {
  await checkBoard(c, 'edit')
  if (!WRITE_ROLES.includes(c.get('teamRole'))) {
    throw new AppError(403, 'forbidden', `Requires one of: ${WRITE_ROLES.join(', ')}`)
  }
}

/** Credentials are always checked against whoever saves, since the runner then runs as them. */
function credentialAccess(c: RunnerContext, selection: unknown) {
  return panelCredentialAccess(c, new ObjectId(c.get('teamId')), selection ?? undefined)
}

boardRunnersRoutes.get('/', async (c) => {
  const { runners, canEdit } = await loadRunners(c)

  return c.json({ runners: runners.map((runner) => serialize(runner, canEdit)) })
})

boardRunnersRoutes.post('/', zv('json', createRunnerSchema), async (c) => {
  const input = c.req.valid('json')

  await checkRunnerAccess(c)
  await assertNoEmbeddedKey(input.code)
  const access = await credentialAccess(c, input.credentialAccess)
  const now = new Date()
  const cadence = input.cadence ?? null
  const runner: BoardRunner = {
    id: new ObjectId().toHexString(),
    code: input.code,
    cadence,
    ...(cadence ? { nextRunAt: nextScheduledRefresh(cadence, now) } : {}),
    ...(access ? { credentialAccess: access } : {}),
    authoredBy: c.get('userId'),
    createdAt: now,
    updatedAt: now,
  }
  const filter = boardFilter(c)
  // The runner and the item it writes come and go together.
  const result = await boards().updateOne(
    {
      ...filter,
      [`runners.${String(MAX_RUNNERS - 1)}`]: { $exists: false },
      [`items.${String(MAX_ITEMS - 1)}`]: { $exists: false },
    },
    {
      $push: { runners: runner, items: { id: runner.id, version: 1, dataJson: '{}' } },
      $currentDate: { updatedAt: true },
    },
  )

  if (!result.matchedCount) {
    const board = await boards().findOne(filter, { projection: { runners: 1, items: 1 } })

    if (!board) throw boardNotFound()
    if ((board.runners?.length ?? 0) >= MAX_RUNNERS) {
      throw new AppError(409, 'board_runner_limit', 'Board has reached its runner limit')
    }
    throw new AppError(409, 'board_item_limit', 'Board has reached its item limit')
  }

  return c.json(serialize(runner, true), 201)
})

boardRunnersRoutes.get('/:runnerId', async (c) => {
  const { runner, canEdit } = await loadRunner(c)

  return c.json(serialize(runner, canEdit))
})

boardRunnersRoutes.patch('/:runnerId', zv('json', updateRunnerSchema), async (c) => {
  const input = c.req.valid('json')

  await checkRunnerAccess(c)
  const { runner: current } = await loadRunner(c, 'edit')

  if (input.code !== undefined) await assertNoEmbeddedKey(input.code)
  const access = await credentialAccess(
    c,
    input.credentialAccess === undefined ? current.credentialAccess : input.credentialAccess,
  )
  const cadence = input.cadence === undefined ? current.cadence : input.cadence
  const set: Record<string, unknown> = {
    'runners.$.cadence': cadence,
    'runners.$.authoredBy': c.get('userId'),
    'runners.$.updatedAt': new Date(),
  }
  const unset: Record<string, ''> = {}

  if (input.code !== undefined) set['runners.$.code'] = input.code
  if (access) set['runners.$.credentialAccess'] = access
  else unset['runners.$.credentialAccess'] = ''
  // Keep the slot already due unless the cadence changed.
  if (!cadence) unset['runners.$.nextRunAt'] = ''
  else if (cadence !== current.cadence || !current.nextRunAt) {
    set['runners.$.nextRunAt'] = nextScheduledRefresh(cadence, new Date())
  }
  // Update the runner only as it was read, so a concurrent save is not undone.
  const updated = await boards().findOneAndUpdate(
    {
      ...boardFilter(c),
      runners: { $elemMatch: { id: current.id, updatedAt: current.updatedAt } },
    },
    {
      $set: set,
      ...(Object.keys(unset).length ? { $unset: unset } : {}),
      $currentDate: { updatedAt: true },
    },
    { projection: { runners: { $elemMatch: { id: current.id } } }, returnDocument: 'after' },
  )
  const runner = updated?.runners?.[0]

  if (!runner) {
    throw new AppError(409, 'board_runner_conflict', 'Board runner changed or was deleted')
  }

  return c.json(serialize(runner, true))
})

boardRunnersRoutes.delete('/:runnerId', async (c) => {
  const id = runnerId(c)

  await checkRunnerAccess(c)
  const result = await boards().updateOne(
    { ...boardFilter(c), 'runners.id': id },
    { $pull: { runners: { id }, items: { id } }, $currentDate: { updatedAt: true } },
  )

  if (!result.matchedCount) {
    await checkRunnerAccess(c)
    throw runnerNotFound()
  }

  return c.body(null, 204)
})

boardRunnersRoutes.post('/:runnerId/run', async (c) => {
  const filter = boardFilter(c)
  const id = runnerId(c)

  await checkRunnerAccess(c)
  if (await startBoardRunner(filter._id, filter.teamId, id)) return c.json({ started: true }, 202)
  await loadRunner(c, 'edit')
  throw new AppError(409, 'board_runner_running', 'Board runner is already running')
})
