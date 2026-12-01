import { describe, expect, test } from 'bun:test'

import { vercelUser } from '@/routes/vercel-app'

import { VERCEL_TOOLS, vercelTokenRevoked, vercelToolArguments } from './vercel'

describe('Vercel tool allow-list', () => {
  test('offers only read tools', () => {
    expect([...VERCEL_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'VERCEL_GET_AUTH_USER',
      'VERCEL_GET_DEPLOYMENT',
      'VERCEL_GET_DEPLOYMENT_EVENTS2',
      'VERCEL_GET_DEPLOYMENTS',
      'VERCEL_GET_PROJECT',
      'VERCEL_GET_PROJECT_DOMAINS',
      'VERCEL_GET_RUNTIME_LOGS',
      'VERCEL_LIST_DOMAINS',
      'VERCEL_LIST_PROJECTS',
      'VERCEL_LIST_TEAMS',
    ])
  })
  test('passes typed arguments through', () => {
    expect(
      vercelToolArguments('VERCEL_GET_DEPLOYMENT', {
        idOrUrl: 'dpl_Abc123',
        teamId: 'team_Abc123',
      }),
    ).toEqual({ idOrUrl: 'dpl_Abc123', teamId: 'team_Abc123' })
  })
  test.each([
    ['VERCEL_GET_DEPLOYMENT', {}],
    ['VERCEL_GET_DEPLOYMENT', { idOrUrl: '../v1/env' }],
    ['VERCEL_GET_DEPLOYMENTS', { limit: 1000 }],
    ['VERCEL_GET_AUTH_USER', { user: 'someone-else' }],
    ['VERCEL_CREATE_A_NEW_DEPLOYMENT', { name: 'x' }],
  ])('refuses %s with %j', (tool, args) => {
    expect(() => vercelToolArguments(tool, args)).toThrow()
  })
})

describe('vercelTokenRevoked', () => {
  test('recognizes a revoked token', () => {
    expect(vercelTokenRevoked('{"status":401,"err":"Invalid token"}')).toBe(true)
  })
  test.each([['{"status":403,"err":"Forbidden"}'], ['{"status":404}'], ['not json'], [undefined]])(
    'treats %j as an ordinary failed read',
    (error) => {
      expect(vercelTokenRevoked(error)).toBe(false)
    },
  )
})

describe('vercelUser', () => {
  test('reads the profile', () => {
    expect(vercelUser({ user: { id: 'u1', username: 'ada', email: 'ada@example.com' } })).toEqual({
      id: 'u1',
      handle: 'ada',
      email: 'ada@example.com',
    })
  })
  test('falls back when the handle is missing', () => {
    expect(vercelUser({ id: '123' })).toEqual({ id: '123', handle: '123', email: null })
  })
  test('rejects a profile without an id', () => {
    expect(() => vercelUser({ username: 'x' })).toThrow()
    expect(() => vercelUser(null)).toThrow()
  })
})
