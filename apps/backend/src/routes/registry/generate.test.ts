import { describe, expect, test } from 'bun:test'

import { buildRegistry } from './generate'

const LIST = { id: 'vault.devices.list', method: 'get', path: '/vault/devices' }
const DELETE_ONE = { id: 'vault.devices.delete', method: 'delete', path: '/vault/devices/:id' }
const CLEAR = { id: 'vault.devices.clear', method: 'delete', path: '/vault/devices' }

type Row = { method: string; path: string }

function idsOf(served: Row[], committed: (typeof LIST)[]) {
  const access = Object.fromEntries(
    served.map((route) => [`${route.method.toUpperCase()} ${route.path}`, 'user' as const]),
  )
  const routes = served.map((route) => ({
    method: route.method.toUpperCase(),
    path: route.path,
    behindRequireAuth: true,
  }))

  return Object.fromEntries(
    buildRegistry(routes, access, committed).map((route) => [
      route.id,
      `${route.method} ${route.path}`,
    ]),
  )
}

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
