import { describe, expect, test } from 'bun:test'

import { buildRegistry } from './generate'

import type { AgentAnswers } from './generate'

const LIST = { id: 'vault.devices.list', method: 'get', path: '/vault/devices' }
const DELETE_ONE = { id: 'vault.devices.delete', method: 'delete', path: '/vault/devices/:id' }
const CLEAR = { id: 'vault.devices.clear', method: 'delete', path: '/vault/devices' }

const ANSWERS = {
  personal: 'allow',
  agent: 'deny',
  run: 'deny',
  bot: 'deny',
  conversation: 'canonical',
  panel: 'deny',
} as const satisfies AgentAnswers

const DECLARED = {
  'vault.devices.delete': ANSWERS,
  'vault.devices.clear': ANSWERS,
  'vault.machines.delete': ANSWERS,
}

type Row = { method: string; path: string }

function build(
  served: Row[],
  committed: (typeof LIST)[],
  declarations: Record<string, AgentAnswers> = DECLARED,
) {
  const access = Object.fromEntries(
    served.map((route) => [`${route.method.toUpperCase()} ${route.path}`, 'user' as const]),
  )
  const routes = served.map((route) => ({
    method: route.method.toUpperCase(),
    path: route.path,
    behindRequireAuth: true,
  }))

  return buildRegistry(routes, access, committed, declarations)
}

const idsOf = (served: Row[], committed: (typeof LIST)[]) =>
  Object.fromEntries(
    build(served, committed).map((route) => [route.id, `${route.method} ${route.path}`]),
  )

describe('who may call a write route', () => {
  test('a declared answer is kept, whatever the access code decides', () => {
    expect(build([DELETE_ONE], [DELETE_ONE])[0]?.agents).toEqual(ANSWERS)
  })

  test('a write route that declares nothing is refused', () => {
    expect(() => build([DELETE_ONE], [DELETE_ONE], {})).toThrow(
      'DELETE /vault/devices/:id does not declare whether it accepts: ' +
        'personal, agent, run, bot, conversation, panel.',
    )
  })

  test('a kind left out is refused', () => {
    const { bot, ...rest } = ANSWERS

    expect(bot).toBe('deny')
    expect(() => build([DELETE_ONE], [], { 'vault.devices.delete': rest })).toThrow(
      'does not declare whether it accepts: bot. ',
    )
  })

  test.each(['post', 'put', 'patch', 'delete'])('%s is a write', (method) => {
    expect(() => build([{ method, path: '/vault/keys' }], [], {})).toThrow('does not declare')
  })

  test('a read route needs no declaration', () => {
    expect(build([LIST], [LIST], {})).toHaveLength(1)
  })
})

describe('ids in a regenerated registry', () => {
  test('a new route never moves a committed id', () => {
    expect(idsOf([LIST, DELETE_ONE, CLEAR], [LIST, DELETE_ONE, CLEAR])).toEqual({
      'vault.devices.list': 'get /vault/devices',
      'vault.devices.delete': 'delete /vault/devices/:id',
      'vault.devices.clear': 'delete /vault/devices',
    })
    expect(() => idsOf([LIST, DELETE_ONE, CLEAR], [LIST, DELETE_ONE])).toThrow(
      'DELETE /vault/devices would get the id vault.devices.delete, which DELETE /vault/devices/:id has. ' +
        'Pick another id, add its row to src/generated/route-registry/vault.routes.ts',
    )
  })

  test('a new route gets an id from its method and path', () => {
    expect(idsOf([LIST, DELETE_ONE], [LIST])).toHaveProperty(['vault.devices.delete'])
  })

  test('two new routes with the same derived id are refused', () => {
    expect(() => idsOf([DELETE_ONE, CLEAR], [])).toThrow('would get the id vault.devices.delete')
  })

  test('an id written by hand is kept', () => {
    const chosen = { ...LIST, id: 'vault.machines.all' }

    expect(idsOf([LIST], [chosen])).toEqual({ 'vault.machines.all': 'get /vault/devices' })
  })

  test('a removed route leaves the registry and the others keep their ids', () => {
    expect(idsOf([DELETE_ONE], [LIST, DELETE_ONE])).toEqual({
      'vault.devices.delete': 'delete /vault/devices/:id',
    })
  })

  test('a renamed path gets a new id, unless its row is edited by hand', () => {
    const renamed = { method: 'delete', path: '/vault/machines/:id' }

    expect(idsOf([renamed], [DELETE_ONE])).toEqual({
      'vault.machines.delete': 'delete /vault/machines/:id',
    })
    expect(idsOf([renamed], [{ ...DELETE_ONE, path: renamed.path }])).toEqual({
      'vault.devices.delete': 'delete /vault/machines/:id',
    })
  })

  test('a route with two ids is refused', () => {
    expect(() => idsOf([LIST], [LIST, { ...LIST, id: 'vault.devices.all' }])).toThrow(
      'GET /vault/devices has two ids, vault.devices.list and vault.devices.all',
    )
  })
})
