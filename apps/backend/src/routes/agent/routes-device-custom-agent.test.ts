import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { AppError } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'

import { assertSealedSettings } from './device-settings-sealed'
import { createDeviceAgentRoutes } from './routes-device-agents'

import type { DeviceAgentRouteDeps } from './routes-device-agents'
import type { AgentDevice } from '@/lib/agent/devices/store'
import type { AuthVariables } from '@/middleware/auth'

const team = '64b5f1c2e4b0a1d2c3e4f501'
const CANARY = 'canary-value'
const program = {
  command: `/opt/${CANARY}/agent`,
  args: ['--acp', CANARY],
  env: { MY_KEY: CANARY },
}
// A cloud computer: its tunnel runs under whoever connected it, its owner is who made it.
const box: AgentDevice = {
  userId: 'transport',
  deviceId: 'box',
  label: 'Box',
  platform: 'linux',
  allowLocalExec: true,
  box: { teamId: team, createdBy: 'owner' } as AgentDevice['box'],
  createdAt: new Date(0),
  updatedAt: new Date(0),
}
let encryption: { state: string } | undefined

useDb({
  db: () => ({ collection: () => ({ findOne: () => Promise.resolve({ encryption }) }) }),
} as never)

const logged: string[] = []
let restore: (() => void)[] = []

beforeEach(() => {
  logged.length = 0
  restore = (['log', 'info', 'warn', 'error'] as const).map((level) => {
    const spy = spyOn(console, level).mockImplementation((...line: unknown[]) => {
      logged.push(line.map(String).join(' '))
    })

    return () => spy.mockRestore()
  })
})
afterEach(() => {
  for (const undo of restore) undo()
  encryption = undefined
})

/** Teammates use the Box; `owner` made it. */
function app(
  overrides: Partial<DeviceAgentRouteDeps> = {},
  {
    actor = 'owner',
    sessionId = 'session' as string | undefined,
    remote = true,
    sealedSettings = true,
  } = {},
) {
  const calls: unknown[][] = []
  const note =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args])

      return Promise.resolve()
    }
  const deps = {
    requireAccess: () => Promise.resolve(box),
    requireOwner: (actorId: string, _team: unknown, _device: unknown, refusal: string) =>
      actorId === 'owner'
        ? Promise.resolve(box)
        : Promise.reject(new AppError(403, 'owner_only', refusal)),
    verifyRecently: note('verified'),
    assertSealed: () => Promise.resolve(),
    isMember: () => Promise.resolve(true),
    getPresence: () =>
      Promise.resolve({
        conn: 'c1',
        seenAt: Date.now(),
        status: {
          agents: {},
          agentInstances: true,
          sealedSettings,
          agentInventory: ['custom'],
          ...(remote && { customAgentRemote: true }),
        },
      }),
    setCustomAgent: note('set'),
    nameCustomAgent: note('named'),
    recordAddition: note('noted'),
    forgetAddition: note('unnoted'),
    removeInstance: note('removed'),
    forgetAgent: note('forgot'),
    recordRemoval: note('queued'),
    settle: note('settled'),
    ...overrides,
  } as unknown as DeviceAgentRouteDeps
  const server = new Hono<{ Variables: AuthVariables }>()

  server.use('*', async (c, next) => {
    c.set('userId', actor)
    if (sessionId) c.set('sessionId', sessionId)
    await next()
  })
  server.onError((error, c) =>
    error instanceof AppError
      ? c.json({ error: error.message, code: error.code }, error.status as 400)
      : c.json({ error: 'Internal error' }, 500),
  )
  server.route('/', createDeviceAgentRoutes(deps).mount())
  const send = async (method: string, query = '', body?: unknown) => {
    const response = await server.request(`/devices/box/agents/custom?teamId=${team}${query}`, {
      method,
      ...(body !== undefined && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    })
    const text = await response.text()

    return {
      status: response.status,
      text,
      code: text && (JSON.parse(text) as { code: string }).code,
    }
  }

  return {
    calls,
    names: () => calls.map(([name]) => name),
    put: (body: unknown = program) => send('PUT', '', { teamId: team, ...(body as object) }),
    remove: (query = '') => send('DELETE', query),
  }
}

const refuse = (code: string) => () => Promise.reject(new AppError(403, code, 'Sign in again'))

test('the owner of a cloud computer adds a Custom ACP to it, noted with who and when', async () => {
  const { put, calls } = app()
  const { status, text } = await put({ ...program, label: 'My agent' })
  const target = { userId: 'transport', actorId: 'owner', deviceId: 'box', teamId: team }

  expect(status).toBe(201)
  expect(JSON.parse(text)).toEqual({ provider: 'custom', runtimeId: 'local_transport_box_custom' })
  expect(calls).toEqual([
    ['verified', 'owner', 'session', true],
    ['set', target, program],
    ['unnoted', 'transport', 'box', 'custom'],
    [
      'noted',
      'transport',
      'box',
      { instanceId: 'custom', userId: 'owner', at: expect.any(Date) as Date },
    ],
    ['named', 'transport', 'box', 'My agent'],
  ])
})

test('neither the answer nor the log holds anything of the program, set or refused', async () => {
  const added = await app().put()
  const refused = await app({
    setCustomAgent: () =>
      Promise.reject(new AppError(409, 'agent_instance_failed', 'This file is not a program.')),
  }).put()
  const crashed = await app({
    setCustomAgent: () => Promise.reject(new Error(`spawn ${CANARY}`)),
  }).put()
  const long = await app().put({ ...program, args: [CANARY.repeat(2_000)] })

  expect([added, refused, crashed, long].map(({ status }) => status)).toEqual([201, 409, 500, 400])
  for (const { text } of [added, refused, crashed, long]) expect(text).not.toContain(CANARY)
  const log = logged.join('\n')

  expect(log).toContain('agent.device.custom_agent_added')
  expect(log).not.toContain(CANARY)
})

test('a teammate who uses the computer neither adds nor removes its Custom ACP', async () => {
  const { put, remove, calls } = app({}, { actor: 'mate' })

  for (const answer of [await put(), await remove(), await remove('&force=true')])
    expect(answer).toMatchObject({ status: 403, code: 'owner_only' })
  expect(calls).toEqual([])
  const own = app()

  expect((await own.remove()).status).toBe(204)
  expect(own.names()).toEqual(['removed', 'forgot'])
})

test('an account that has not signed in lately, and a token, reach no computer', async () => {
  for (const code of ['reauth_required', 'session_required']) {
    const { put, calls } = app({ verifyRecently: refuse(code) })

    expect(await put()).toMatchObject({ status: 403, code })
    expect(calls).toEqual([])
  }
})

test('a computer whose owner has not allowed it there gets nothing, and asks for no sign-in', async () => {
  const { put, calls } = app({}, { remote: false })

  expect(await put()).toMatchObject({ status: 409, code: 'custom_agent_remote_disabled' })
  expect(calls).toEqual([])
})

test('an earlier removal the computer has not run yet goes first, so it cannot take the new one', async () => {
  const removal = {
    id: 'r1',
    agent: { provider: 'custom' as const },
    actorId: 'owner',
    teamId: team,
    at: new Date(0),
  }
  const { put, names } = app({
    requireOwner: () => Promise.resolve({ ...box, removedAgents: [removal] }),
  })

  expect(await put()).toMatchObject({ status: 409, code: 'agent_removal_pending' })
  expect(names()).toEqual(['settled'])
})

test('a malformed or oversized program is refused before anything else', async () => {
  const { put, calls } = app()

  for (const bad of [
    { command: ' ' },
    { command: '/opt/agent', args: 'x' },
    { command: '/opt/agent', env: { KEY: 1 } },
    { command: '/opt/agent', args: ['x'.repeat(16_000)] },
    { command: '/opt/agent\0' },
    { command: '/opt/agent', args: ['a\0b'] },
    { command: '/opt/agent', env: { KEY: 'a\0b' } },
    {
      command: '/opt/agent',
      env: Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`K${index}`, ''])),
    },
  ])
    expect((await put(bad)).status).toBe(400)
  expect(calls).toEqual([])
})

test('an encrypted team’s program reaches the computer only sealed, its name beside it', async () => {
  encryption = { state: 'on' }
  const { put, calls } = app({ assertSealed: assertSealedSettings })
  const sealed = `e2e1.1.${'A'.repeat(80)}`

  expect(await put()).toMatchObject({ status: 409, code: 'team_end_to_end_encrypted' })
  expect(calls).toEqual([])
  expect((await put({ ...program, sealed, label: 'My agent' })).status).toBe(201)
  expect(calls[1]?.[2]).toEqual({ sealed })
  expect(calls.at(-1)).toEqual(['named', 'transport', 'box', 'My agent'])

  const older = app({ assertSealed: assertSealedSettings }, { sealedSettings: false })

  expect(await older.put({ sealed })).toMatchObject({
    status: 409,
    code: 'computer_update_required',
  })
  expect(older.calls).toEqual([])
})
