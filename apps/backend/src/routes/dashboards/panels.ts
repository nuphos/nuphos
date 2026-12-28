import { createHash } from 'node:crypto'

import { ObjectId } from 'mongodb'
import { z } from 'zod'

import {
  executePanel,
  resolveLastSuccessfulPanelSnapshots,
  resolvePanelSnapshots,
} from '@/lib/dashboards/exec-service'
import { dashboardCadenceUpdate, setDashboardCadence } from '@/lib/dashboards/refresh-cadence'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import {
  nuphosDashboards,
  dashboardPanelAlerts,
  dashboardPanels,
  dashboardPanelSnapshots,
} from '@/models'
import { intersectTriggerCredentialAccess } from '@/lib/agent/trigger-credential-access'
import { resolveAgentCredentialAccess } from '@/routes/agent/credential-resolve'
import { getAgentCredentialAccess, normalizeCredentialAccess } from '@/routes/agent-sessions/shared'

import { loadDashboard, loadPanel, viewerOf } from './access'
import { cadenceSchema } from './dashboards'
import { assertNoEmbeddedKey } from './panel-code'
import { appendScriptVersion, serializePanel, serializeSnapshot } from './serialize'

import type { DashboardsArea, DashboardsRouter } from './router'
import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { AgentRef } from '@/lib/agents/identity'
import type { NuphosDashboard, DashboardPanel, DashboardPanelScriptVersion } from '@/models'

/** How often a save is applied again when other saves of the panel come first. */
const MAX_SAVE_TRIES = 3

const panelKindSchema = z.enum(['chart', 'scalar', 'table'])

const createPanelSchema = z.object({
  title: z.string().trim().min(1).max(200),
  kind: panelKindSchema,
  code: z.string().min(1).max(200_000),
  // Panel-specific non-time config (provider, accountId, filters…). The time
  // window is NOT settable here — it always comes from the dashboard.
  staticParams: z.record(z.unknown()).optional(),
  /** Sets the dashboard's schedule; accepted for desktops that still edit it per panel. */
  cadence: cadenceSchema.optional(),
  credentialAccess: z.record(z.unknown()).optional(),
})

/** Selections are checked against the member's allow lists and, for a
 *  conversation, held to what it holds — also when none is given, which
 *  would otherwise mean every credential the member can reach. */
export async function panelCredentialAccess(
  c: { get(key: 'userId'): string },
  teamId: ObjectId,
  selection: unknown,
  existing?: AgentCredentialAccess,
): Promise<AgentCredentialAccess | undefined> {
  const requested =
    selection === undefined
      ? existing && { ...existing, ...normalizeCredentialAccess(existing) }
      : (
          await resolveAgentCredentialAccess({
            teamId: teamId.toHexString(),
            userId: c.get('userId'),
            selection,
          })
        ).access
  const agent = (c as unknown as { get(key: 'conversationAgent'): AgentRef | undefined }).get(
    'conversationAgent',
  )

  if (!agent) return requested
  // A conversation with nothing stored yet holds an unstamped empty selection.
  const held = {
    updatedAt: new Date(),
    updatedBy: c.get('userId'),
    ...(await getAgentCredentialAccess(agent, teamId.toHexString())),
  }

  return intersectTriggerCredentialAccess(requested ?? held, held)
}

const updatePanelSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  kind: panelKindSchema.optional(),
  code: z.string().min(1).max(200_000).optional(),
  staticParams: z.record(z.unknown()).nullable().optional(),
  /** Sets the dashboard's schedule; accepted for desktops that still edit it per panel. */
  cadence: cadenceSchema.nullable().optional(),
  /** null restores the default: what a new conversation starts with. */
  credentialAccess: z.record(z.unknown()).nullable().optional(),
})

const snapshotListSchema = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) })

export function registerDashboardPanelRoutes(router: DashboardsRouter, area: DashboardsArea): void {
  router.handle(`teams.${area}.panels.create`, zv('json', createPanelSchema), async (c) => {
    const { teamId, dashboard } = await loadDashboard(
      c.get('teamId'),
      c.req.param('dashboardId'),
      viewerOf(c),
      'edit',
    )
    const input = c.req.valid('json')

    await assertNoEmbeddedKey(input.code)
    const now = new Date()
    const version: DashboardPanelScriptVersion = {
      version: 1,
      code: input.code,
      codeHash: createHash('sha256').update(input.code).digest('hex'),
      authoredBy: c.get('userId'),
      createdAt: now,
    }
    const credentialAccess = await panelCredentialAccess(c, teamId, input.credentialAccess)
    const doc: DashboardPanel = {
      _id: new ObjectId(),
      teamId,
      dashboardId: dashboard._id,
      title: input.title,
      kind: input.kind,
      scriptVersion: 1,
      versions: [version],
      ...(input.staticParams ? { staticParams: input.staticParams } : {}),
      ...(credentialAccess ? { credentialAccess } : {}),
      createdBy: c.get('userId'),
      createdAt: now,
      updatedAt: now,
    }

    await dashboardPanels().insertOne(doc)
    // Append to the dashboard layout so it renders on the canvas. Simple flow
    // placement; the client can rearrange via PUT /:dashboardId.
    const cadence = input.cadence ? dashboardCadenceUpdate(dashboard, input.cadence, now).set : {}

    await nuphosDashboards().updateOne(
      { _id: dashboard._id, teamId },
      {
        $push: { layout: { panelId: doc._id, x: 0, y: dashboard.layout.length, w: 12, h: 8 } },
        $set: { updatedAt: now, ...cadence },
      },
    )
    // Kick off the first run in the background and return immediately with the
    // `running` snapshot — the client polls it to completion. Alert evaluation
    // fires from the background completion.
    const snapshot = await executePanel({ teamId, dashboard, panel: doc })

    return c.json(serializePanel(doc, { ...dashboard, ...cadence }, snapshot, null, true), 201)
  })

  router.handle(`teams.${area}.panels.put`, zv('json', updatePanelSchema), async (c) => {
    const input = c.req.valid('json')
    const save = async () => {
      const { teamId, dashboard, panel } = await loadPanel(
        c.get('teamId'),
        c.req.param('dashboardId'),
        c.req.param('panelId'),
        viewerOf(c),
        'edit',
      )

      if (input.code !== undefined) await assertNoEmbeddedKey(input.code)
      // Later than the save it builds on, also within the same millisecond.
      const now = new Date(Math.max(Date.now(), panel.updatedAt.getTime() + 1))
      const set: Partial<DashboardPanel> = { updatedAt: now }
      const unset: Record<string, ''> = {}

      if (input.title !== undefined) set.title = input.title
      if (input.kind !== undefined) set.kind = input.kind
      if (input.staticParams === null) unset.staticParams = ''
      else if (input.staticParams !== undefined) set.staticParams = input.staticParams
      const credentialAccess =
        input.credentialAccess === null
          ? await panelCredentialAccess(c, teamId, undefined)
          : await panelCredentialAccess(c, teamId, input.credentialAccess, panel.credentialAccess)

      if (credentialAccess) set.credentialAccess = credentialAccess
      else if (input.credentialAccess === null) unset.credentialAccess = ''

      // Editing code appends a new version; old snapshots keep their version.
      if (input.code !== undefined) {
        const bumped = appendScriptVersion(
          panel.versions,
          panel.scriptVersion,
          input.code,
          c.get('userId'),
          now,
        )

        if (bumped) {
          set.scriptVersion = bumped.scriptVersion
          set.versions = bumped.versions
        }
      }

      // Update the panel only as it was read, so a concurrent save is not undone.
      const updated = await dashboardPanels().findOneAndUpdate(
        { _id: panel._id, teamId, updatedAt: panel.updatedAt },
        Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set },
        { returnDocument: 'after' },
      )

      return updated && { teamId, dashboard, updated }
    }
    let saved = await save()

    // Another save came first: apply this one to the panel as it is now.
    for (let tries = 1; !saved && tries < MAX_SAVE_TRIES; tries++) saved = await save()
    if (!saved) {
      throw new AppError(409, 'panel_conflict', 'The panel kept changing. Save it again.')
    }
    const { teamId, dashboard, updated } = saved
    const scheduled = await setDashboardCadence(dashboard, input.cadence)
    const [snapshots, successfulSnapshots] = await Promise.all([
      resolvePanelSnapshots(teamId, dashboard, [updated]),
      resolveLastSuccessfulPanelSnapshots(teamId, [updated]),
    ])

    const panelId = updated._id.toHexString()

    return c.json(
      serializePanel(
        updated,
        scheduled,
        snapshots.get(panelId) ?? null,
        successfulSnapshots.get(panelId) ?? null,
        true,
      ),
    )
  })

  router.handle(`teams.${area}.panels.delete`, async (c) => {
    const { teamId, panel } = await loadPanel(
      c.get('teamId'),
      c.req.param('dashboardId'),
      c.req.param('panelId'),
      viewerOf(c),
      'edit',
    )

    await Promise.all([
      dashboardPanelSnapshots().deleteMany({ teamId, panelId: panel._id }),
      dashboardPanelAlerts().deleteMany({ teamId, panelId: panel._id }),
    ])
    await dashboardPanels().deleteOne({ _id: panel._id, teamId })
    await nuphosDashboards().updateOne(
      { _id: panel.dashboardId, teamId },
      { $pull: { layout: { panelId: panel._id } }, $set: { updatedAt: new Date() } },
    )

    return c.body(null, 204)
  })

  router.handle(
    `teams.${area}.panels.snapshots.list`,
    zv('query', snapshotListSchema),
    async (c) => {
      const { teamId, panel } = await loadPanel(
        c.get('teamId'),
        c.req.param('dashboardId'),
        c.req.param('panelId'),
        viewerOf(c),
        'read',
      )
      const { limit } = c.req.valid('query')
      const rows = await dashboardPanelSnapshots()
        .find({ teamId, panelId: panel._id })
        .sort({ requestedAt: -1 })
        .limit(limit)
        .toArray()

      return c.json({ snapshots: rows.map(serializeSnapshot) })
    },
  )

  router.handle(`teams.${area}.panels.snapshots.get`, async (c) => {
    const { teamId, panel } = await loadPanel(
      c.get('teamId'),
      c.req.param('dashboardId'),
      c.req.param('panelId'),
      viewerOf(c),
      'read',
    )
    const sid = parseObjectId(c.req.param('snapshotId'), 'snapshotId')
    const snapshot = await dashboardPanelSnapshots().findOne({
      _id: sid,
      teamId,
      panelId: panel._id,
    })

    if (!snapshot)
      throw new AppError(404, 'snapshot_not_found', 'Snapshot not found for this panel')

    return c.json(serializeSnapshot(snapshot))
  })
}
