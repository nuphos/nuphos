import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { AppError } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'
import { createRouter } from '@/routes/registry/router'

import { registerDashboardAlertRoutes } from './alerts'
import { registerDashboardRoutes } from './dashboards'
import { registerDashboardExecutionRoutes } from './execution'
import { registerDashboardPanelRoutes } from './panels'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

type Row = Record<string, unknown>

const teamId = new ObjectId()
let store: Record<string, Row[]> = {}
const rowsOf = (name: string) => store[name] ?? []

const same = (a: unknown, b: unknown) => String(a) === String(b)

function matches(row: Row, query: Row): boolean {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or') return (value as Row[]).some((part) => matches(row, part))
    if (value && typeof value === 'object' && !(value instanceof ObjectId)) {
      const op = value as Row

      if ('$ne' in op) return !same(row[key], op.$ne)
      if ('$in' in op) return (op.$in as unknown[]).some((v) => same(row[key], v))
    }

    return same(row[key], value)
  })
}

function cursorOf(rows: Row[]) {
  const cursor = {
    sort: () => cursor,
    limit: () => cursor,
    next: () => Promise.resolve(rows[0] ?? null),
    toArray: () => Promise.resolve(rows),
  }

  return cursor
}

useDb({
  db: () => ({
    collection: (name: string) => {
      const rows = () => {
        store[name] ??= []

        return store[name]
      }

      return {
        find: (query: Row) => cursorOf(rows().filter((row) => matches(row, query))),
        findOne: (query: Row) => Promise.resolve(rows().find((row) => matches(row, query)) ?? null),
        insertOne: (doc: Row) => {
          rows().push(doc)

          return Promise.resolve({ insertedId: doc._id })
        },
        findOneAndUpdate: (query: Row, update: { $set?: Row; $unset?: Row }) => {
          const row = rows().find((r) => matches(r, query))

          if (!row) return Promise.resolve(null)
          Object.assign(row, update.$set)
          for (const key of Object.keys(update.$unset ?? {})) delete row[key]

          return Promise.resolve(row)
        },
        updateOne: () => Promise.resolve({}),
        deleteOne: (query: Row) => {
          store[name] = rows().filter((row) => !matches(row, query))

          return Promise.resolve({})
        },
        deleteMany: (query: Row) => {
          store[name] = rows().filter((row) => !matches(row, query))

          return Promise.resolve({})
        },
      }
    },
  }),
})

const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError((err, c) =>
  err instanceof AppError
    ? c.json({ error: err.message }, err.status as 403)
    : c.json({ error: String(err) }, 500),
)
app.use('*', async (c, next) => {
  c.set('teamId', teamId.toHexString() as VerifiedTeamId)
  c.set('userId', c.req.header('x-user') ?? 'nobody')
  c.set('teamRole', (c.req.header('x-role') ?? 'EDITOR') as TeamAuthVariables['teamRole'])
  await next()
})
const router = createRouter('/teams/:teamId/dashboards', app)

registerDashboardRoutes(router, 'dashboards')
registerDashboardPanelRoutes(router, 'dashboards')
registerDashboardAlertRoutes(router, 'dashboards')
registerDashboardExecutionRoutes(router, 'dashboards')

type Who = { user: string; role: 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER' }
const member = (role: Who['role']): Who => ({ user: new ObjectId().toHexString(), role })
const owner = member('EDITOR')
const viewerOwner = member('VIEWER')
const teammate = member('EDITOR')
const admin = member('ADMINISTRATOR')
// No longer in the team: kept in its member list with `deletedAt`.
const former = member('EDITOR')

function call(who: Who, method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { 'x-user': who.user, 'x-role': who.role, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function dashboard(createdBy: string, visibility?: 'personal' | 'team') {
  const now = new Date('2026-11-17T00:00:00Z')

  return {
    _id: new ObjectId(),
    teamId,
    name: `${createdBy} ${visibility ?? 'legacy'}`,
    layout: [],
    timeRange: { periodStart: new Date('2026-11-01T00:00:00Z'), periodEnd: now },
    ...(visibility ? { visibility } : {}),
    createdBy,
    createdAt: now,
    updatedAt: now,
  }
}

const range = { periodStart: '2026-11-01T00:00:00.000Z', periodEnd: '2026-11-17T00:00:00.000Z' }

let personal: ReturnType<typeof dashboard>
let shared: ReturnType<typeof dashboard>
let legacy: ReturnType<typeof dashboard>
let left: ReturnType<typeof dashboard>
let panelId: ObjectId

beforeEach(() => {
  personal = dashboard(owner.user, 'personal')
  shared = dashboard(owner.user, 'team')
  legacy = dashboard(teammate.user)
  left = dashboard(former.user, 'personal')
  panelId = new ObjectId()
  store = {
    teams: [
      {
        _id: teamId,
        members: [
          ...[owner, viewerOwner, teammate, admin].map((who) => ({
            userId: new ObjectId(who.user),
            role: who.role,
          })),
          { userId: new ObjectId(former.user), role: former.role, deletedAt: new Date() },
        ],
      },
    ],
    cost_dashboards: [personal, shared, legacy, left],
    cost_panels: [
      { _id: panelId, teamId, dashboardId: personal._id, title: 'Spend', kind: 'scalar' },
    ],
    cost_panel_alerts: [{ _id: new ObjectId(), teamId, panelId, threshold: 10 }],
  }
})

describe('the dashboard list', () => {
  test('a member sees team dashboards and their own personal ones, not another member’s', async () => {
    const mine = (await (await call(owner, 'GET', '/')).json()) as { dashboards: { id: string }[] }
    const theirs = (await (await call(teammate, 'GET', '/')).json()) as {
      dashboards: { id: string }[]
      formerMembers?: unknown
    }

    expect(mine.dashboards.map((d) => d.id)).toContain(personal._id.toHexString())
    expect(theirs.dashboards.map((d) => d.id)).not.toContain(personal._id.toHexString())
    expect(theirs.dashboards.map((d) => d.id)).toContain(legacy._id.toHexString())
    expect(theirs.formerMembers).toBeUndefined()
  })

  test('an Administrator lists the personal dashboards of those no longer in the team, not a current member’s', async () => {
    const body = (await (await call(admin, 'GET', '/')).json()) as {
      dashboards: { id: string }[]
      formerMembers: { id: string; visibility: string; layout: unknown }[]
    }
    const ids = [...body.dashboards, ...body.formerMembers].map((d) => d.id)

    expect(ids).not.toContain(personal._id.toHexString())
    expect(body.formerMembers.map((d) => d.id)).toEqual([left._id.toHexString()])
    expect(body.formerMembers[0]?.layout).toEqual([])
  })
})

describe('another member’s personal dashboard', () => {
  const base = () => `/${personal._id.toHexString()}`
  const panel = () => `${base()}/panels/${panelId.toHexString()}`

  test('reads as not found to teammates and Administrators: dashboard, snapshots and alert', async () => {
    for (const who of [teammate, admin]) {
      expect((await call(who, 'GET', base())).status).toBe(404)
      expect((await call(who, 'GET', `${panel()}/snapshots`)).status).toBe(404)
      expect((await call(who, 'GET', `${panel()}/alert`)).status).toBe(404)
    }
  })

  test('cannot be changed by a teammate or an Administrator', async () => {
    for (const who of [teammate, admin]) {
      expect((await call(who, 'PUT', base(), { name: 'Taken' })).status).toBe(404)
      expect((await call(who, 'DELETE', panel())).status).toBe(404)
    }
    expect(personal.name).toBe(`${owner.user} personal`)
  })

  test('cannot be deleted by an Administrator while its creator is in the team', async () => {
    expect((await call(admin, 'DELETE', base())).status).toBe(404)
    expect(rowsOf('cost_dashboards').map((d) => String(d._id))).toContain(String(personal._id))
  })

  test('its creator reads it with edit rights', async () => {
    // The read itself is what is checked here, not how a panel serializes.
    store.cost_panels = []
    const res = await call(owner, 'GET', base())
    const body = (await res.json()) as { canEdit: boolean; dashboard: { visibility: string } }

    expect(res.status).toBe(200)
    expect(body.canEdit).toBe(true)
    expect(body.dashboard.visibility).toBe('personal')
  })
})

describe('a personal dashboard whose creator is no longer in the team', () => {
  const base = () => `/${left._id.toHexString()}`

  beforeEach(() => {
    store.cost_panels = []
  })

  test('an Administrator can open it and edit it; an Editor still cannot see it', async () => {
    const res = await call(admin, 'GET', base())
    const body = (await res.json()) as { canEdit: boolean }

    expect(res.status).toBe(200)
    expect(body.canEdit).toBe(true)
    expect((await call(teammate, 'GET', base())).status).toBe(404)
  })

  test('an Administrator can move it to Team', async () => {
    expect((await call(admin, 'PUT', base(), { visibility: 'team' })).status).toBe(200)
    expect(left.visibility).toBe('team')
  })

  test('an Administrator can delete it', async () => {
    expect((await call(admin, 'DELETE', base())).status).toBe(204)
    expect(rowsOf('cost_dashboards').map((d) => String(d._id))).not.toContain(String(left._id))
  })
})

describe('retirement', () => {
  test('a new dashboard is refused, whoever asks', async () => {
    for (const who of [owner, viewerOwner]) {
      const res = await call(who, 'POST', '/', {
        name: 'New',
        timeRange: range,
        visibility: 'personal',
      })

      expect(res.status).toBe(410)
    }
    expect(rowsOf('cost_dashboards')).toHaveLength(4)
  })

  test('a converted dashboard is still read, but nothing on it changes', async () => {
    Object.assign(shared, { convertedAt: new Date('2026-12-30T00:00:00Z') })
    const path = `/${shared._id.toHexString()}`
    const read = await call(owner, 'GET', path)
    const body = (await read.json()) as { canEdit: boolean; dashboard: { convertedAt: string } }

    expect(read.status).toBe(200)
    expect(body.canEdit).toBe(false)
    expect(body.dashboard.convertedAt).toBe('2026-12-30T00:00:00.000Z')
    expect((await call(owner, 'PUT', path, { cadence: 'daily' })).status).toBe(409)
    expect((await call(admin, 'DELETE', path)).status).toBe(409)
    const panel = await call(owner, 'POST', `${path}/panels`, {
      title: 'Spend',
      kind: 'scalar',
      code: 'emit(1)',
    })

    expect(panel.status).toBe(409)
    expect(rowsOf('cost_dashboards')).toContain(shared)
  })

  test.each([
    ['PUT', '/panels/:panel', { title: 'Renamed' }],
    ['DELETE', '/panels/:panel', undefined],
    ['POST', '/panels/:panel/execute', {}],
    ['POST', '/refresh', {}],
    [
      'PUT',
      '/panels/:panel/alert',
      {
        enabled: true,
        metric: { extract: 'scalar' },
        condition: { op: 'gt', threshold: 1 },
        channels: [{ type: 'slack', channelId: 'C1' }],
      },
    ],
    ['DELETE', '/panels/:panel/alert', undefined],
  ])('a converted dashboard refuses %s %s', async (method, path, body) => {
    Object.assign(shared, { convertedAt: new Date('2026-12-30T00:00:00Z') })
    const res = await call(
      owner,
      method,
      `/${shared._id.toHexString()}${path.replace(':panel', panelId.toHexString())}`,
      body,
    )

    expect(res.status).toBe(409)
  })
})

describe('editing and visibility', () => {
  test('a Viewer edits their own personal dashboard, but not a team one', async () => {
    const own = dashboard(viewerOwner.user, 'personal')

    rowsOf('cost_dashboards').push(own)
    expect(
      (await call(viewerOwner, 'PUT', `/${own._id.toHexString()}`, { name: 'Renamed' })).status,
    ).toBe(200)
    expect(
      (await call(viewerOwner, 'PUT', `/${shared._id.toHexString()}`, { name: 'Renamed' })).status,
    ).toBe(403)
  })

  test('only the creator shares a personal dashboard, and a Viewer creator cannot', async () => {
    const own = dashboard(viewerOwner.user, 'personal')

    rowsOf('cost_dashboards').push(own)
    expect(
      (await call(viewerOwner, 'PUT', `/${own._id.toHexString()}`, { visibility: 'team' })).status,
    ).toBe(403)
    expect(
      (await call(owner, 'PUT', `/${personal._id.toHexString()}`, { visibility: 'team' })).status,
    ).toBe(200)
    expect(personal.visibility).toBe('team')
  })

  test('only the creator makes a team dashboard personal again', async () => {
    expect(
      (await call(admin, 'PUT', `/${shared._id.toHexString()}`, { visibility: 'personal' })).status,
    ).toBe(403)
    expect(
      (await call(owner, 'PUT', `/${shared._id.toHexString()}`, { visibility: 'personal' })).status,
    ).toBe(200)
    expect(shared.visibility).toBe('personal')
  })
})

describe('panel scripts', () => {
  const base = () => `/${shared._id.toHexString()}`
  const panel = () => `${base()}/panels/${panelId.toHexString()}`
  const versionsOf = () => (rowsOf('cost_panels')[0]?.versions as unknown[]).length

  beforeEach(() => {
    const now = new Date('2026-11-17T00:00:00Z')

    store.cost_panels = [
      {
        _id: panelId,
        teamId,
        dashboardId: shared._id,
        title: 'Spend',
        kind: 'scalar',
        scriptVersion: 1,
        versions: [
          { version: 1, code: 'emit(1)', codeHash: 'h1', authoredBy: owner.user, createdAt: now },
        ],
        createdBy: owner.user,
        createdAt: now,
        updatedAt: now,
      },
    ]
  })

  test('a team dashboard sends panel code to those who can edit it, not to a Viewer', async () => {
    for (const who of [owner, teammate, admin, viewerOwner]) {
      const body = (await (await call(who, 'GET', base())).json()) as {
        canEdit: boolean
        panels: { code: string; versions: { version: number }[] }[]
      }

      expect(body.panels[0]?.code).toBe(body.canEdit ? 'emit(1)' : '')
      expect(body.panels[0]?.versions).toHaveLength(1)
      expect(body.canEdit).toBe(who !== viewerOwner)
    }
  })

  test('code holding a key or a password in a URL is refused and nothing is stored', async () => {
    const created = await call(owner, 'POST', `${base()}/panels`, {
      title: 'Spend',
      kind: 'scalar',
      code: "const id = 'AKIAIOSFODNN7EXAMPLE'\nemit(1)",
    })

    expect(created.status).toBe(400)
    expect(((await created.json()) as { error: string }).error).toContain('credentialAccess')
    expect(rowsOf('cost_panels')).toHaveLength(1)

    for (const code of [
      "const db = connect('postgres://app:S3cretPassw0rd@db.example.com:5432/prod')",
      "const db = connect('mongodb+srv://app:Xy9Lmq2Pzz@cluster0.example.net/db')",
    ]) {
      expect((await call(owner, 'PUT', panel(), { code })).status).toBe(400)
    }
    expect(versionsOf()).toBe(1)
  })

  test('code that reads a selected credential when it runs is saved', async () => {
    const code = [
      'const creds = await nuphos.get(`/teams/${params.teamId}/cloudflare-accounts/${params.accountId}/credentials`)',
      'const res = await fetch(url, { headers: { Authorization: `Bearer ${creds.token}` } })',
      'const apiKey = creds.apiKey',
      'const db = `postgres://${creds.user}:${creds.password}@${creds.host}/db`',
    ].join('\n')
    const res = await call(owner, 'PUT', panel(), { code })

    expect(res.status).toBe(200)
    expect(((await res.json()) as { code: string }).code).toBe(code)
    expect(versionsOf()).toBe(2)
  })
})
