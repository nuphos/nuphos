import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { errorHandler } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'

import { loginRole, registerRuntimeLoginRoutes } from './runtime-login'

import type { NuphosTeamRole } from '@/lib/identity/types'
import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

function app(userId: string, teamRole: NuphosTeamRole, teamId = 't1') {
  const teamScoped = new Hono<{ Variables: TeamAuthVariables }>()

  teamScoped.use('*', async (c, next) => {
    c.set('userId', userId)
    c.set('teamId', teamId as VerifiedTeamId)
    c.set('teamRole', teamRole)
    await next()
  })
  teamScoped.post('/agent-runtimes/:runtimeId/login', loginRole(manages), (c) =>
    c.json({ ok: true }),
  )
  registerRuntimeLoginRoutes(teamScoped)
  teamScoped.onError(errorHandler)

  return teamScoped
}

// Who manages each computer now. box-2 was handed from u2 to u3, so its runtime id still names
// u2; u4 manages box-1 for u1, and u5 only uses it.
const managers: Record<string, string[]> = { 'box-1': ['u1', 'u4'], 'box-2': ['u3'] }
const manages = (userId: string, _teamId: string, deviceId: string) =>
  Promise.resolve(managers[deviceId]?.includes(userId) === true)

const MINE = 'local_u1_box-1'
const THEIRS = 'local_u2_box-2'
const post = (a: Hono<{ Variables: TeamAuthVariables }>, runtimeId: string) =>
  a.request(`/agent-runtimes/${runtimeId}/login`, { method: 'POST' })

let encryption: { state: string; since: Date } | undefined

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const ADMIN = '64b5f1c2e4b0a1d2c3e4f502'

// One team, whose administrator has a computer with no sign-in under way.
useDb({
  db: () => ({
    collection: (name: string) => ({
      findOne: () =>
        Promise.resolve(
          name === 'teams'
            ? {
                _id: new ObjectId(TEAM),
                ownerID: new ObjectId(ADMIN),
                createdAt: new Date(0),
                members: [{ userId: new ObjectId(ADMIN), role: 'ADMINISTRATOR' }],
                encryption,
              }
            : name === 'agent_devices'
              ? { userId: ADMIN, deviceId: 'mac', label: 'Mac' }
              : null,
        ),
    }),
  }),
} as never)

describe('who may start an agent sign-in', () => {
  test('an editor signs in the agent on their own computer or Box', async () => {
    expect((await post(app('u1', 'EDITOR'), MINE)).status).toBe(200)
  })

  test('an editor cannot sign in a teammate computer or a team agent', async () => {
    const editor = app('u1', 'EDITOR')

    expect((await post(editor, THEIRS)).status).toBe(403)
    expect((await post(editor, 'managed-1')).status).toBe(403)
  })

  test('an administrator signs in team agents as before', async () => {
    expect((await post(app('admin', 'ADMINISTRATOR'), 'managed-1')).status).toBe(200)
    expect((await post(app('admin', 'ADMINISTRATOR'), THEIRS)).status).toBe(200)
  })

  test('a manager signs in the agents of a computer they manage; one who only uses it cannot', async () => {
    expect((await post(app('u4', 'EDITOR'), MINE)).status).toBe(200)
    expect((await post(app('u5', 'EDITOR'), MINE)).status).toBe(403)
  })

  test('a Box handed to a new owner is theirs to sign in, not its previous owner’s', async () => {
    expect((await post(app('u3', 'VIEWER'), THEIRS)).status).toBe(200)
    expect((await post(app('u2', 'EDITOR'), THEIRS)).status).toBe(403)
  })
})

test('an encrypted team’s sign-in takes only an answer sealed for a computer that opens it', async () => {
  const admin = app(ADMIN, 'ADMINISTRATOR', TEAM)
  const attemptId = crypto.randomUUID()
  const answer = async (given: object) => {
    const response = await admin.request(`/agent-runtimes/local_${ADMIN}_mac_codex/login/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId, ...given }),
    })

    return ((await response.json()) as { error: { code: string } }).error.code
  }
  const sealed = `e2e1.1.${'A'.repeat(80)}`
  const connect = (sealedSettings?: boolean) =>
    runtimePresenceStore().claim(ADMIN, 'mac', 'c1', {
      conn: 'c1',
      seenAt: Date.now(),
      status: { agents: {}, sealedSettings },
    })

  encryption = { state: 'on', since: new Date(0) }
  expect(await answer({ code: 'sk-key' })).toBe('team_end_to_end_encrypted')
  expect(await answer({ sealed: 'sk-key' })).toBe('team_end_to_end_encrypted')
  expect(await answer({ code: 'sk-key', sealed })).toBe('validation_error')
  expect(await answer({ sealed })).toBe('runtime_offline')
  await connect()
  expect(await answer({ sealed })).toBe('computer_update_required')
  await connect(true)
  expect(await answer({ sealed })).toBe('runtime_login_not_found')
  encryption = undefined
  expect(await answer({ code: 'sk-key' })).toBe('runtime_login_not_found')
})
