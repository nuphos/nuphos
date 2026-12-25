import { describe, expect, test } from 'bun:test'

import { supabaseOrganization } from '@/routes/supabase-app'

import {
  SUPABASE_READ_TOOLS,
  SUPABASE_TOOLS,
  SUPABASE_WRITE_TOOLS,
  isSupabaseWriteTool,
  supabaseToolArguments,
  supabaseUpstreamStatus,
} from './supabase'
import { sanitizeSupabaseToolData } from './supabase-write-tools'

const REF = 'abcdefghijklmnopqrst'

describe('Supabase tool allow-list', () => {
  test('exposes the curated 19 read tools and 16 write tools', () => {
    expect([...SUPABASE_READ_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'SUPABASE_GENERATE_TYPESCRIPT_TYPES',
      'SUPABASE_GET_FUNCTION',
      'SUPABASE_GET_FUNCTION_BODY',
      'SUPABASE_GET_MIGRATION',
      'SUPABASE_GET_PERFORMANCE_ADVISORS',
      'SUPABASE_GET_PROJECT',
      'SUPABASE_GET_PROJECT_LOGS',
      'SUPABASE_GET_SECURITY_ADVISORS',
      'SUPABASE_GET_STORAGE_CONFIG',
      'SUPABASE_GET_TABLE_SCHEMAS',
      'SUPABASE_GETS_PROJECT_S_SERVICE_HEALTH_STATUS',
      'SUPABASE_LIST_ALL_ORGANIZATIONS',
      'SUPABASE_LIST_ALL_PROJECTS',
      'SUPABASE_LIST_BRANCHES',
      'SUPABASE_LIST_BUCKETS',
      'SUPABASE_LIST_FUNCTIONS',
      'SUPABASE_LIST_MIGRATION_HISTORY',
      'SUPABASE_LIST_TABLES',
      'SUPABASE_RUN_READ_ONLY_QUERY',
    ])
    expect([...SUPABASE_WRITE_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'SUPABASE_APPLY_A_MIGRATION',
      'SUPABASE_BETA_RUN_SQL_QUERY',
      'SUPABASE_CREATE_BULK_SECRETS',
      'SUPABASE_CREATE_FUNCTION',
      'SUPABASE_CREATE_STORAGE_BUCKET',
      'SUPABASE_DELETE_FUNCTION',
      'SUPABASE_DELETE_SECRETS',
      'SUPABASE_DELETE_STORAGE_OBJECT',
      'SUPABASE_DEPLOY_FUNCTION',
      'SUPABASE_LIST_STORAGE_OBJECTS',
      'SUPABASE_UPDATE_A_FUNCTION',
      'SUPABASE_UPDATE_PROJECT',
      'SUPABASE_UPDATE_PROJECT_AUTH_CONFIG',
      'SUPABASE_UPDATE_PROJECT_POSTGREST_CONFIG',
      'SUPABASE_UPDATE_STORAGE_BUCKET',
      'SUPABASE_UPDATE_STORAGE_CONFIG',
    ])
    expect(SUPABASE_TOOLS.size).toBe(SUPABASE_READ_TOOLS.size + SUPABASE_WRITE_TOOLS.size)
    expect(isSupabaseWriteTool('SUPABASE_APPLY_A_MIGRATION')).toBe(true)
    expect(isSupabaseWriteTool('SUPABASE_RUN_READ_ONLY_QUERY')).toBe(false)
  })

  test('passes typed read and write arguments through', () => {
    expect(
      supabaseToolArguments('SUPABASE_RUN_READ_ONLY_QUERY', { ref: REF, query: 'select 1' }),
    ).toEqual({ ref: REF, query: 'select 1' })
    expect(
      supabaseToolArguments('SUPABASE_APPLY_A_MIGRATION', {
        ref: REF,
        name: 'add_orders_index',
        query: 'create index idx_orders_created on public.orders(created_at)',
      }),
    ).toEqual({
      ref: REF,
      name: 'add_orders_index',
      query: 'create index idx_orders_created on public.orders(created_at)',
    })
    expect(
      supabaseToolArguments('SUPABASE_UPDATE_PROJECT_AUTH_CONFIG', {
        ref: REF,
        site_url: 'https://app.example.com',
        disable_signup: true,
      }),
    ).toEqual({ ref: REF, site_url: 'https://app.example.com', disable_signup: true })
    expect(
      supabaseToolArguments('SUPABASE_CREATE_BULK_SECRETS', {
        ref: REF,
        secrets: [{ name: 'APP_WEBHOOK_KEY', value: 'placeholder-value' }],
      }),
    ).toEqual({ ref: REF, secrets: [{ name: 'APP_WEBHOOK_KEY', value: 'placeholder-value' }] })
  })

  test.each([
    ['SUPABASE_GET_PROJECT', {}],
    ['SUPABASE_GET_PROJECT', { ref: '../v1/projects' }],
    ['SUPABASE_GET_TABLE_SCHEMAS', { project_ref: REF, table_names: [] }],
    ['SUPABASE_LIST_ALL_PROJECTS', { user: 'someone-else' }],
    ['SUPABASE_DEPLOY_FUNCTION', { ref: REF, file_url: 'https://example.com/fn.ts' }],
    [
      'SUPABASE_UPDATE_PROJECT_AUTH_CONFIG',
      { ref: REF, smtp_pass: 'not-allowed', external_github_secret: 'not-allowed' },
    ],
    [
      'SUPABASE_CREATE_BULK_SECRETS',
      { ref: REF, secrets: [{ name: 'SUPABASE_RESERVED', value: 'x' }] },
    ],
    [
      'SUPABASE_DELETE_STORAGE_OBJECT',
      { project_ref: REF, bucket_name: 'avatars', object_path: '../secret.txt' },
    ],
    ['SUPABASE_DELETE_PROJECT', { ref: REF }],
    ['SUPABASE_GET_PROJECT_API_KEYS', { ref: REF }],
    ['SUPABASE_GET_PROJECT_POSTGREST_CONFIG', { ref: REF }],
    ['SUPABASE_GET_PROJECT_SIGNING_KEYS', { ref: REF }],
    ['SUPABASE_LIST_SECRETS', { ref: REF }],
    ['SUPABASE_UPDATE_DATABASE_PASSWORD', { ref: REF, password: 'x' }],
  ])('refuses %s with %j', (tool, args) => {
    expect(() => supabaseToolArguments(tool, args)).toThrow()
  })
})

describe('sanitizeSupabaseToolData', () => {
  test('strips non-allowlisted Auth config fields from PATCH responses', () => {
    expect(
      sanitizeSupabaseToolData('SUPABASE_UPDATE_PROJECT_AUTH_CONFIG', {
        site_url: 'https://app.example.com',
        disable_signup: true,
        smtp_pass: 'fixture-smtp-secret',
        external_github_secret: 'fixture-oauth-secret',
        security_captcha_secret: 'fixture-captcha-secret',
      }),
    ).toEqual({
      site_url: 'https://app.example.com',
      disable_signup: true,
    })
  })

  test('strips nested Auth config secrets under details', () => {
    expect(
      sanitizeSupabaseToolData('SUPABASE_UPDATE_PROJECT_AUTH_CONFIG', {
        details: {
          jwt_exp: 3600,
          external_google_secret: 'fixture-google-secret',
        },
      }),
    ).toEqual({ details: { jwt_exp: 3600 } })
  })

  test('reduces secret write responses to a minimal acknowledgement', () => {
    expect(
      sanitizeSupabaseToolData('SUPABASE_CREATE_BULK_SECRETS', [{ name: 'A', value: 'raw' }]),
    ).toEqual({ updated: true })
    expect(sanitizeSupabaseToolData('SUPABASE_DELETE_SECRETS', { deleted: ['A'] })).toEqual({
      updated: true,
    })
  })
})

describe('supabaseUpstreamStatus', () => {
  test('reads the status from the data, then from a JSON error', () => {
    expect(supabaseUpstreamStatus({ status_code: 400 }, 'ERROR: 42883')).toBe(400)
    expect(supabaseUpstreamStatus({}, '{"status":401,"err":"Invalid token"}')).toBe(401)
  })
  test.each([['not json'], ['null'], ['{"status":"401"}'], [undefined]])(
    'finds no status in %j',
    (error) => {
      expect(supabaseUpstreamStatus(null, error)).toBeUndefined()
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
