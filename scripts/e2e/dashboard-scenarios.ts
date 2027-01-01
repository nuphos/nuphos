// Scenarios about who sees a dashboard (#2988) and when it refreshes on schedule (#3822),
// run against the real backend through its API: members of one team, signed in with email codes.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import { until } from './processes.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

export type Member = { email: string; token: string; id: string }

/** The fields these scenarios read from the backend's answers. */
type Answer = {
  token?: string
  id?: string
  invitation?: { id: string }
  members?: { id: string; email: string }[]
  dashboards?: { id: string }[]
  formerMembers?: { id: string }[]
  nextRefreshAt?: string | null
  dashboard?: {
    lastScheduledRefreshAt: string | null
    nextRefreshAt: string | null
    timeRange: { periodEnd: string }
  }
}

export function api(stack: Stack, token: string) {
  return async (method: string, path: string, body?: unknown) => {
    const response = await fetch(stack.apiUrl + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()

    return { status: response.status, body: text ? (JSON.parse(text) as Answer) : ({} as Answer) }
  }
}

/** Signs a new person in with an email code and has the team's owner invite them in. */
export async function joinTeam(stack: Stack, name: string): Promise<Member> {
  const email = `e2e-${name}-${String(Date.now())}@example.com`
  const anonymous = api(stack, '')

  await anonymous('POST', '/auth/email/request-code', { email })
  await until(`${name}'s sign-in code to be logged`, async () => stack.signInCode(email))
  const signedIn = await anonymous('POST', '/auth/email/verify-code', {
    email,
    code: stack.signInCode(email),
  })
  const token = String(signedIn.body.token)
  const owner = api(stack, stack.token)
  const invited = await owner('POST', `/teams/${stack.teamId}/invitations`, {
    inviteeEmail: email,
  })
  const accepted = await api(stack, token)(
    'POST',
    `/invitations/${String(invited.body.invitation?.id)}/accept`,
  )

  if (accepted.status >= 300) throw new Error(`${name} could not join: ${accepted.status}`)
  const members = await owner('GET', `/teams/${stack.teamId}/members`)
  const id = (members.body.members ?? []).find((member) => member.email === email)?.id

  if (!id) throw new Error(`${name} is not listed as a member`)

  return { email, token, id }
}

function expectStatus(label: string, actual: number, expected: number) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`)
}

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')

/** A member's user id, as `token` sees the team. */
export async function memberId(stack: Stack, token: string, teamId: string, email: string) {
  const members = await api(stack, token)('GET', `/teams/${teamId}/members`)
  const id = (members.body.members ?? []).find((member) => member.email === email)?.id

  if (!id) throw new Error(`${email} is not listed as a member`)

  return id
}

/** Stores a dashboard of the last 30 days: the API creates none since they retired (#7457). */
export function seedDashboard(
  stack: Stack,
  createdBy: string,
  name: string,
  visibility: 'team' | 'personal' = 'team',
  teamId = stack.teamId,
): string {
  const script = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const [teamId, createdBy, name, visibility] = process.argv.slice(2)
    const now = new Date()
    const { insertedId } = await client.db('nuphos_e2e').collection('cost_dashboards').insertOne({
      teamId: new ObjectId(teamId), name, visibility, layout: [], createdBy,
      createdAt: now, updatedAt: now,
      timeRange: { periodStart: new Date(now - 30 * 86_400_000), periodEnd: now },
    })
    console.log(insertedId.toHexString())
    await client.close()`

  return execFileSync('bun', ['-e', script, stack.mongoUri, teamId, createdBy, name, visibility], {
    cwd: BACKEND_DIR,
    encoding: 'utf8',
    timeout: 10_000,
  }).trim()
}

/** A personal dashboard with one panel, of `member`'s. */
async function personalDashboard(stack: Stack, member: Member, name: string) {
  const as = api(stack, member.token)
  const id = seedDashboard(stack, member.id, name, 'personal')
  const panel = await as('POST', `/teams/${stack.teamId}/dashboards/${id}/panels`, {
    title: 'Spend',
    kind: 'scalar',
    code: 'export default async () => ({ kind: "scalar", title: "Spend", value: 1 })',
  })

  expectStatus(`${name}'s panel created`, panel.status, 201)

  return { id, panelId: String(panel.body.id) }
}

const DAY_MS = 86_400_000

/** Next 00:00 UTC after `now`: when every rolling range starts its new day. */
function nextRollover(now: Date): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + DAY_MS,
  ).toISOString()
}

/** Puts the dashboard where it is just after a rollover: yesterday's window, its slot due. */
function makeRefreshDue(stack: Stack, dashboardId: string, yesterday: { start: Date; end: Date }) {
  const script = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    await client.db('nuphos_e2e').collection('cost_dashboards').updateOne(
      { _id: new ObjectId(process.argv[2]) },
      { $set: {
        nextRefreshAt: new Date(Date.now() - 1000),
        'timeRange.periodStart': new Date(process.argv[3]),
        'timeRange.periodEnd': new Date(process.argv[4]),
      } },
    )
    await client.close()`

  execFileSync(
    'bun',
    [
      '-e',
      script,
      stack.mongoUri,
      dashboardId,
      yesterday.start.toISOString(),
      yesterday.end.toISOString(),
    ],
    { cwd: BACKEND_DIR, timeout: 10_000 },
  )
}

export const dashboardScenarios: Scenario[] = [
  {
    // #3822: rolling ranges start their new day at 00:00 UTC, and so does the schedule.
    name: 'a daily dashboard is scheduled at the range rollover, and the scheduled run rolls its window to today',
    run: async (_page, stack) => {
      const as = api(stack, stack.token)
      const team = `/teams/${stack.teamId}/dashboards`
      const owner = await memberId(stack, stack.token, stack.teamId, stack.email)
      const id = seedDashboard(stack, owner, 'Rollover E2E')
      const path = `${team}/${id}`
      const scheduled = await as('PUT', path, { cadence: 'daily', rangePreset: 'last30' })

      expectStatus('daily refresh set', scheduled.status, 200)
      if (scheduled.body.nextRefreshAt !== nextRollover(new Date()))
        throw new Error(`next refresh at ${String(scheduled.body.nextRefreshAt)}, not 00:00 UTC`)

      const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`)
      const due = new Date()

      makeRefreshDue(stack, id, {
        start: new Date(today.getTime() - 30 * DAY_MS),
        end: new Date(today.getTime() - 1),
      })
      // The scheduler sweeps every 2 s on the e2e stack (backend-env.ts), once a minute otherwise.
      await until(
        'the scheduled run to roll the window to today',
        async () => {
          const dashboard = (await as('GET', path)).body.dashboard

          return (
            dashboard?.lastScheduledRefreshAt &&
            new Date(dashboard.lastScheduledRefreshAt) >= due &&
            dashboard.timeRange.periodEnd ===
              new Date(today.getTime() + DAY_MS - 1).toISOString() &&
            dashboard.nextRefreshAt === nextRollover(new Date())
          )
        },
        150_000,
      )
    },
  },
  {
    name: 'a personal dashboard stays its creator’s until shared, and an Administrator takes it over once they leave',
    // No registered runtime remains, so a panel has nothing to run on.
    expected: /"event":"dashboard\.panel\.exec_failed"/,
    run: async (_page, stack) => {
      const a = await joinTeam(stack, 'creator')
      const b = await joinTeam(stack, 'teammate')
      // The team's owner, who created it, is its Administrator.
      const admin = api(stack, stack.token)
      const team = `/teams/${stack.teamId}/dashboards`
      const mine = await personalDashboard(stack, a, 'Personal E2E')
      const paths = {
        dashboard: `${team}/${mine.id}`,
        snapshots: `${team}/${mine.id}/panels/${mine.panelId}/snapshots`,
        alert: `${team}/${mine.id}/panels/${mine.panelId}/alert`,
      }

      // Its creator reads it, its snapshot and its alert.
      for (const [what, path] of Object.entries(paths)) {
        expectStatus(
          `creator reads the ${what}`,
          (await api(stack, a.token)('GET', path)).status,
          200,
        )
      }
      // A teammate and the Administrator get 404 on all three while the creator is in the team.
      for (const [who, as] of [
        ['teammate', api(stack, b.token)],
        ['Administrator', admin],
      ] as const) {
        for (const [what, path] of Object.entries(paths)) {
          expectStatus(`${who} reads the ${what}`, (await as('GET', path)).status, 404)
        }
        const listed = await as('GET', team)
        const ids = [...(listed.body.dashboards ?? []), ...(listed.body.formerMembers ?? [])].map(
          (d: { id: string }) => d.id,
        )

        if (ids.includes(mine.id)) throw new Error(`${who} lists the creator's personal dashboard`)
      }
      expectStatus('Administrator deletes it', (await admin('DELETE', paths.dashboard)).status, 404)

      // Shared with the team, the teammate reads it.
      const shared = await api(stack, a.token)('PUT', paths.dashboard, { visibility: 'team' })

      expectStatus('creator shares it', shared.status, 200)
      expectStatus(
        'teammate reads it once shared',
        (await api(stack, b.token)('GET', paths.dashboard)).status,
        200,
      )

      // Once its creator is no longer in the team, the Administrator takes a personal one over.
      const left = await personalDashboard(stack, a, 'Left behind E2E')
      const leftPath = `${team}/${left.id}`

      expectStatus(
        'creator removed from the team',
        (await admin('DELETE', `/teams/${stack.teamId}/members/${a.id}`)).status,
        204,
      )
      const listed = await admin('GET', team)

      if (!(listed.body.formerMembers ?? []).some((d) => d.id === left.id)) {
        throw new Error('the Administrator does not list the personal dashboard left behind')
      }
      expectStatus('Administrator opens it', (await admin('GET', leftPath)).status, 200)
      expectStatus(
        'teammate still cannot read it',
        (await api(stack, b.token)('GET', leftPath)).status,
        404,
      )
      expectStatus(
        'Administrator moves it to Team',
        (await admin('PUT', leftPath, { visibility: 'team' })).status,
        200,
      )
      expectStatus(
        'teammate reads it once moved to Team',
        (await api(stack, b.token)('GET', leftPath)).status,
        200,
      )
    },
  },
]
