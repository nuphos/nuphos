import { describe, expect, test } from 'bun:test'

import { supabaseUser } from '@/routes/supabase-app'

import { SUPABASE_TOOLS, supabaseTokenRevoked, supabaseToolArguments } from './supabase'

describe('Supabase tool allow-list', () => {
  test('offers only read tools', () => {
    expect([...SUPABASE_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'SUPABASE_GET_PERFORMANCE_ADVISORS',
      'SUPABASE_GET_PROFILE',
      'SUPABASE_GET_PROJECT',
      'SUPABASE_GET_PROJECT_LOGS',
      'SUPABASE_GET_SECURITY_ADVISORS',
      'SUPABASE_GET_TABLE_SCHEMAS',
      'SUPABASE_GETS_PROJECT_S_SERVICE_HEALTH_STATUS',
      'SUPABASE_LIST_ALL_ORGANIZATIONS',
      'SUPABASE_LIST_ALL_PROJECTS',
      'SUPABASE_LIST_FUNCTIONS',
      'SUPABASE_LIST_MIGRATION_HISTORY',
      'SUPABASE_LIST_TABLES',
      'SUPABASE_RUN_READ_ONLY_QUERY',
    ])
  })
  test('passes typed arguments through', () => {
    expect(
      supabaseToolArguments('SUPABASE_RUN_READ_ONLY_QUERY', {
        ref: 'abcdefghijklmnopqrst',
        query: 'select 1',
      }),
    ).toEqual({ ref: 'abcdefghijklmnopqrst', query: 'select 1' })
  })
  test.each([
    ['SUPABASE_GET_PROJECT', {}],
    ['SUPABASE_GET_PROJECT', { ref: '../v1/projects' }],
    ['SUPABASE_GET_TABLE_SCHEMAS', { project_ref: 'abcdefghijklmnopqrst', table_names: [] }],
    ['SUPABASE_GET_PROFILE', { user: 'someone-else' }],
    ['SUPABASE_BETA_RUN_SQL_QUERY', { ref: 'abcdefghijklmnopqrst', query: 'drop table x' }],
  ])('refuses %s with %j', (tool, args) => {
    expect(() => supabaseToolArguments(tool, args)).toThrow()
  })
})

describe('supabaseTokenRevoked', () => {
  test('recognizes a revoked token', () => {
    expect(supabaseTokenRevoked('{"status":401,"err":"Invalid token"}')).toBe(true)
  })
  test.each([['{"status":403,"err":"Forbidden"}'], ['{"status":404}'], ['not json'], [undefined]])(
    'treats %j as an ordinary failed read',
    (error) => {
      expect(supabaseTokenRevoked(error)).toBe(false)
    },
  )
})

describe('supabaseUser', () => {
  test('reads the profile', () => {
    expect(
      supabaseUser({ gotrue_id: 'u1', username: 'ada', primary_email: 'ada@example.com' }),
    ).toEqual({ id: 'u1', handle: 'ada', email: 'ada@example.com' })
  })
  test('falls back when the handle is missing', () => {
    expect(supabaseUser({ id: '123', primary_email: 'a@example.com' })).toEqual({
      id: '123',
      handle: 'a@example.com',
      email: 'a@example.com',
    })
  })
  test('rejects a profile without an id', () => {
    expect(() => supabaseUser({ username: 'x' })).toThrow()
    expect(() => supabaseUser(null)).toThrow()
  })
})
