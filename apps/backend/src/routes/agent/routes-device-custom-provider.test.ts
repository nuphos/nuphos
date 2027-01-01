import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { AppError } from '@/lib/errors'
import { createRouter } from '@/routes/registry/router'

import { customProviderRoutes } from './routes-device-custom-provider'

import type { HostDevice } from './device-agent-host'
import type { AuthVariables } from '@/middleware/auth'

const team = '69e989027ab63e8d6a0ffcb6'
const added = '11111111-1111-4111-8111-111111111111'
const target = { userId: 'owner', actorId: 'member', deviceId: 'mac', teamId: team }
const saved = { baseUrl: 'https://gw.example.com/v1', models: ['glm-4.6'], hasKey: true }

function app(
  {
    customProviders,
    agentInstances = true,
    encrypted = false,
  }: { customProviders?: string[]; agentInstances?: boolean; encrypted?: boolean } = {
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
        presence: { status: { agents: {}, agentInstances: true, customProviders } },
      } as unknown as HostDevice)
    },
    assertSealed: (_team, settings) =>
      encrypted && !('sealed' in settings)
        ? Promise.reject(new AppError(409, 'team_end_to_end_encrypted', 'Update the app'))
        : Promise.resolve(),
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
      ? c.json({ code: error.code }, error.status as 400)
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
  const { log, send } = app({ customProviders: ['codex'], encrypted: true })
  const refused = [409, { code: 'team_end_to_end_encrypted' }]
  const sent = { teamId: team, sealed: 'e2e1.1.x' }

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
