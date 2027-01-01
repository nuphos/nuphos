import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

const calls: unknown[][] = []

mock.module('../atlas/client.ts', {
  namedExports: {
    call: (...args: unknown[]) => {
      // Whether the team encrypts is asked before settings leave; this one does not.
      if (args[1] !== '/teams/team-1') calls.push(args)

      return Promise.resolve({})
    },
  },
})
const { boxChannels } = await import('./channels-box.ts')

test('Box IPC channels scope the list and every Box action to the page team', async () => {
  await boxChannels['box:listDevices']()
  await boxChannels['box:listDevices'](null, { teamId: 'team-1' })
  await boxChannels['box:create'](null, 'demo', 'team-1')
  await boxChannels['box:create'](null, undefined, 'team-1')
  await boxChannels['box:create'](null, undefined, 'team-1', 8)
  await boxChannels['box:create'](null, 'demo', 'team-1', 4, { everyone: true, userIds: [] })
  await boxChannels['box:pause'](null, 'dev/1', 'team-1')
  await boxChannels['box:resume'](null, 'dev/1', 'team-1')
  await boxChannels['box:removeDevice'](null, 'dev/1', 'team-1')
  await boxChannels['box:teamComputers'](null, 'team/1')
  await boxChannels['box:removeTeamComputer'](null, 'team/1', 'u/1', 'dev/1')
  await boxChannels['box:rename'](null, 'dev/1', 'team-1', 'Build Box')
  await boxChannels['box:createAgent'](null, 'dev/1', 'team-1', 'codex')
  await boxChannels['box:setCustomAgent'](null, 'dev/1', 'team-1', {
    command: '/a',
    args: [],
    env: {},
  })
  await boxChannels['box:renameAgent'](null, 'dev/1', 'team-1', 'claude-code', 'Main')
  await boxChannels['box:setAccess'](null, 'dev/1', 'team-1', { everyone: false, userIds: ['u1'] })

  assert.deepEqual(
    calls.map(([method, route, body]) => [method, route, body]),
    [
      ['GET', '/agent/devices', undefined],
      ['GET', '/agent/devices?teamId=team-1', undefined],
      ['POST', '/agent/devices', { teamId: 'team-1', label: 'demo' }],
      ['POST', '/agent/devices', { teamId: 'team-1' }],
      ['POST', '/agent/devices', { teamId: 'team-1', vcpus: 8 }],
      [
        'POST',
        '/agent/devices',
        { teamId: 'team-1', label: 'demo', vcpus: 4, access: { everyone: true, userIds: [] } },
      ],
      ['POST', '/agent/devices/dev%2F1/pause?teamId=team-1', undefined],
      ['POST', '/agent/devices/dev%2F1/resume?teamId=team-1', undefined],
      ['DELETE', '/agent/devices/dev%2F1?teamId=team-1', undefined],
      ['GET', '/teams/team%2F1/computers', undefined],
      ['DELETE', '/teams/team%2F1/computers/u%2F1/dev%2F1', undefined],
      ['PATCH', '/agent/devices/dev%2F1?teamId=team-1', { label: 'Build Box' }],
      ['POST', '/agent/devices/dev%2F1/agents', { teamId: 'team-1', provider: 'codex' }],
      [
        'PUT',
        '/agent/devices/dev%2F1/agents/custom',
        { command: '/a', args: [], env: {}, teamId: 'team-1' },
      ],
      ['PATCH', '/agent/devices/dev%2F1/agents/claude-code', { teamId: 'team-1', label: 'Main' }],
      [
        'PUT',
        '/agent/devices/dev%2F1/box/access?teamId=team-1',
        { everyone: false, userIds: ['u1'] },
      ],
    ],
  )
})

test('Box IPC channels read, save, remove and test the provider of one agent', async () => {
  const value = { baseUrl: 'https://gw.example/v1', models: [], apiKey: 'sk-fictional' }
  const route = '/agent/devices/dev%2F1/agents/i%2F1/custom-provider'

  calls.length = 0
  await boxChannels['box:customProvider'](null, 'dev/1', 'team-1', 'i/1')
  await boxChannels['box:setCustomProvider'](null, 'dev/1', 'team-1', 'i/1', value)
  await boxChannels['box:setCustomProvider'](null, 'dev/1', 'team-1', 'i/1', null)
  await boxChannels['box:checkCustomProvider'](null, 'dev/1', 'team-1', 'i/1', value)

  assert.deepEqual(
    calls.map(([method, path, body]) => [method, path, body]),
    [
      ['GET', `${route}?teamId=team-1`, undefined],
      ['PUT', route, { teamId: 'team-1', ...value }],
      ['DELETE', `${route}?teamId=team-1`, undefined],
      ['POST', `${route}/check`, { teamId: 'team-1', ...value }],
    ],
  )
})

test('Box IPC channels add every agent a Box offers', async () => {
  calls.length = 0
  for (const provider of ['claude-code', 'codex', 'grok', 'antigravity', 'opencode'])
    await boxChannels['box:createAgent'](null, 'dev/1', 'team-1', provider)

  assert.deepEqual(
    calls.map(([, , body]) => (body as { provider: string }).provider),
    ['claude-code', 'codex', 'grok', 'antigravity', 'opencode'],
  )
  assert.throws(() => boxChannels['box:createAgent'](null, 'dev/1', 'team-1', 'gemini'), TypeError)
})

test('Box IPC channels reject arguments that are not strings', () => {
  assert.throws(() => boxChannels['box:pause'](null, 42, 'team-1'), TypeError)
  // A Box action without its team never reaches the backend.
  const untyped = boxChannels['box:pause'] as (...args: unknown[]) => unknown

  assert.throws(() => untyped(null, 'dev/1'), TypeError)
  assert.throws(() => boxChannels['box:rename'](null, 'dev/1', undefined, 'x'), TypeError)
  assert.throws(
    () => boxChannels['box:setAccess'](null, 'dev/1', 'team-1', { everyone: 'yes', userIds: [] }),
    TypeError,
  )
  assert.throws(() => boxChannels['box:create'](null, 'team-1', {}), TypeError)
})

test('Saving Manage access keeps the managers the owner chose', async () => {
  calls.length = 0
  await boxChannels['localShare:set'](null, 'dev/1', 'team-1', {
    level: 'full',
    everyone: false,
    userIds: ['avery', 'blake'],
    managerIds: ['blake'],
  })

  assert.deepEqual(
    calls.map(([method, route, body]) => [method, route, body]),
    [
      [
        'PUT',
        '/agent/devices/dev%2F1/share?teamId=team-1',
        { level: 'full', everyone: false, userIds: ['avery', 'blake'], managerIds: ['blake'] },
      ],
    ],
  )
})

test("A manager's save sends no managers, so the server keeps its own", async () => {
  calls.length = 0
  await boxChannels['localShare:set'](null, 'dev/1', 'team-1', {
    level: 'approve',
    everyone: true,
    userIds: [],
  })

  assert.deepEqual(
    calls.map(([, , body]) => body),
    [{ level: 'approve', everyone: true, userIds: [] }],
  )
  assert.equal(Object.hasOwn(calls[0]?.[2] as object, 'managerIds'), false)
})

test('Saving Manage access rejects managers that are not a list of ids', () => {
  for (const managerIds of ['blake', [42], null, { 0: 'blake' }])
    assert.throws(
      () =>
        boxChannels['localShare:set'](null, 'dev/1', 'team-1', {
          level: 'full',
          everyone: false,
          userIds: [],
          managerIds,
        }),
      TypeError,
    )
})
