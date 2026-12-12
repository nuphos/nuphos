import { describe, expect, test } from 'bun:test'

import { supabaseOrganization } from '@/routes/supabase-app'

import { SUPABASE_TOOLS, supabaseTokenRevoked, supabaseToolArguments } from './supabase'

describe('Supabase tool allow-list', () => {
  test('offers only read tools', () => {
    expect([...SUPABASE_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'SUPABASE_GET_PERFORMANCE_ADVISORS',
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
    ['SUPABASE_LIST_ALL_PROJECTS', { user: 'someone-else' }],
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

describe('supabaseOrganization', () => {
  test('reads the one granted organization', () => {
    expect(supabaseOrganization({ details: [{ id: 'o1', name: 'Acme', slug: 'acme' }] })).toEqual({
      id: 'o1',
      name: 'Acme',
    })
  })
  test('falls back to the id when the name is missing', () => {
    expect(supabaseOrganization({ details: [{ id: 'o1' }] })).toEqual({ id: 'o1', name: 'o1' })
  })
  test('rejects anything but exactly one organization with an id', () => {
    expect(() => supabaseOrganization({ details: [] })).toThrow()
    expect(() => supabaseOrganization({ details: [{ id: 'a' }, { id: 'b' }] })).toThrow()
    expect(() => supabaseOrganization({ details: [{ name: 'x' }] })).toThrow()
    expect(() => supabaseOrganization(null)).toThrow()
  })
})
