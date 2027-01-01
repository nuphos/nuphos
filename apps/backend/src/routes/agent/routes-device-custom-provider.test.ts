import { afterEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { AppError } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'
import { createRouter } from '@/routes/registry/router'

import { assertSealedSettings } from './device-settings-sealed'
import { customProviderRoutes } from './routes-device-custom-provider'

import type { HostDevice } from './device-agent-host'
import type { AuthVariables } from '@/middleware/auth'

const team = '69e989027ab63e8d6a0ffcb6'
const added = '11111111-1111-4111-8111-111111111111'
const target = { userId: 'owner', actorId: 'member', deviceId: 'mac', teamId: team }
const saved = { baseUrl: 'https://gw.example.com/v1', models: ['glm-4.6'], hasKey: true }

let encryption: { state: string } | undefined

useDb({
  db: () => ({ collection: () => ({ findOne: () => Promise.resolve({ encryption }) }) }),
} as never)
afterEach(() => {
  encryption = undefined
})

function app(
  {
    customProviders,
    agentInstances = true,
    sealedSettings = true,
  }: { customProviders?: string[]; agentInstances?: boolean; sealedSettings?: boolean } = {
    customProviders: ['codex'],
  },
) {
  const log: unknown[] = []
  const routes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())

  customProviderRoutes(routes, {
    hostDevice: (c, level, candidate) => {
      log.push([level, candidate ?? c.req.query('teamId')])
      if (!agentInstances)
        return Promise.reject(new AppError(409, 'agent_instances_unavailable', 'Update Nuphos.'))

      return Promise.resolve({
        target,
        presence: { status: { agents: {}, agentInstances: true, customProviders, sealedSettings } },
      } as unknown as HostDevice)
    },
    assertSealed: assertSealedSettings,
    readCustomProvider: (_target, agent) => {
      log.push(agent)

      return Promise.resolve(saved)
    },
    setCustomProvider: (to, agent, value) => {
      log.push([to, agent, value])

      return Promise.resolve()
    },
    checkCustomProvider: (_target, agent, value) => {
      log.push([agent, value])

      return Promise.resolve({ host: 'gw.example.com', reached: true, ms: 12 })
    },
  })
  const server = routes.mount()

  server.onError((error, c) =>
    error instanceof AppError
      ? c.json({ code: error.code, details: error.details }, error.status as 400)
      : c.json({ error: error.message }, 500),
  )

  return {
    log,
    send: async (method: string, agent: string, body?: object, path = '') => {
      const query = body ? '' : `?teamId=${team}`
      const response = await server.request(
        `/devices/mac/agents/${agent}/custom-provider${path}${query}`,
        {
          method,
          ...(body
            ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : {}),
        },
      )
      const text = await response.text()

      return [response.status, text ? JSON.parse(text) : null]
    },
  }
}

const sealed = `e2e1.1.${'A'.repeat(80)}`
const value = { baseUrl: 'https://gw.example.com/v1', models: ['glm-4.6'], apiKey: 'sk-fake' }

test('whoever uses a computer reads, saves, tests and removes an agent’s provider', async () => {
  const { log, send } = app()

  expect(await send('GET', added)).toEqual([200, { provider: saved }])
  expect(await send('PUT', added, { teamId: team, ...value })).toEqual([200, { ok: true }])
  expect(await send('POST', 'codex', { teamId: team, ...value, type: 'azure' }, '/check')).toEqual([
    200,
    { host: 'gw.example.com', reached: true, ms: 12 },
  ])
  expect(await send('DELETE', 'codex')).toEqual([204, null])
  expect(log).toEqual([
    ['use', team],
    { instanceId: added },
    ['use', team],
    [target, { instanceId: added }, value],
    ['use', team],
    [{ provider: 'codex' }, { ...value, type: 'azure' }],
    ['use', team],
    [target, { provider: 'codex' }, null],
  ])
})

test('a computer that does not offer it, and an agent that is none, are told apart', async () => {
  const unavailable = [409, { code: 'custom_provider_unavailable' }]

  expect(await app({}).send('PUT', added, value)).toEqual(unavailable)
  expect(await app({ agentInstances: false }).send('GET', added)).toEqual(unavailable)
  expect(await app().send('GET', 'nothing')).toEqual([404, { code: 'agent_not_found' }])
})

test('more than one request to the computer holds is refused before it is sent', async () => {
  const { log, send } = app()
  const models = Array.from({ length: 100 }, () => 'm'.repeat(200))

  expect(await send('PUT', added, { teamId: team, ...value, models })).toEqual([
    400,
    { code: 'custom_provider_invalid' },
  ])
  expect(log).toEqual([['use', team]])
})

test('an encrypted team’s provider reaches the computer only sealed, and only that', async () => {
  encryption = { state: 'on' }
  const { log, send } = app()
  const refused = [409, { code: 'team_end_to_end_encrypted' }]
  const sent = { teamId: team, sealed }

  expect(await send('PUT', added, { teamId: team, ...value })).toEqual(refused)
  expect(await send('POST', 'codex', { teamId: team, ...value }, '/check')).toEqual(refused)
  log.length = 0
  // What stands beside the sealed text goes no further.
  expect((await send('PUT', added, { ...value, ...sent }))[0]).toBe(200)
  expect((await send('POST', 'codex', sent, '/check'))[0]).toBe(200)
  expect(log).toEqual([
    ['use', team],
    [target, { instanceId: added }, { sealed: sent.sealed }],
    ['use', team],
    [{ provider: 'codex' }, { sealed: sent.sealed }],
  ])
  expect((await send('PUT', added, { ...sent, sealed: 'x'.repeat(16_001) }))[0]).toBe(400)
})

test('a computer whose Nuphos cannot open sealed settings is named, and sent none', async () => {
  const { log, send } = app({ customProviders: ['codex'], sealedSettings: false })
  const refused = [409, { code: 'computer_update_required' }]

  for (const state of ['on', undefined]) {
    encryption = state ? { state } : undefined
    expect(await send('PUT', added, { teamId: team, sealed })).toEqual(refused)
    expect(await send('POST', 'codex', { teamId: team, sealed }, '/check')).toEqual(refused)
  }
  expect((await send('PUT', added, { teamId: team, ...value }))[0]).toBe(200)
  expect(log.slice(4)).toEqual([
    ['use', team],
    [target, { instanceId: added }, value],
  ])
})

test('settings that lack a field are answered with its name', async () => {
  const { send } = app()

  expect(await send('PUT', added, { teamId: team, models: [] })).toMatchObject([
    400,
    { details: { fieldErrors: { baseUrl: ['Required'] } } },
  ])
  expect(await send('PUT', added, { ...value, sealed: 1 })).toMatchObject([
    400,
    { details: { fieldErrors: { sealed: [expect.stringContaining('string')] } } },
  ])
})
