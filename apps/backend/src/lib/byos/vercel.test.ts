import { describe, expect, test } from 'bun:test'

import { vercelUser } from '@/routes/vercel-app'

import {
  executeVercelTool,
  VERCEL_READ_TOOLS,
  VERCEL_TOOLS,
  VERCEL_WRITE_TOOLS,
  vercelPermissionDenied,
  vercelTokenRevoked,
  sanitizeVercelToolData,
  vercelToolArguments,
} from './vercel'

describe('Vercel tool allow-list', () => {
  test('separates curated read tools and write tools with zero overlap', () => {
    expect([...VERCEL_READ_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'VERCEL_GET_AUTH_USER',
      'VERCEL_GET_DEPLOYMENT',
      'VERCEL_GET_DEPLOYMENT_EVENTS2',
      'VERCEL_GET_DEPLOYMENTS',
      'VERCEL_GET_DOMAIN_CONFIG',
      'VERCEL_GET_PROJECT',
      'VERCEL_GET_PROJECT_DOMAINS',
      'VERCEL_GET_RUNTIME_LOGS',
      'VERCEL_GET_STORAGE_STORE',
      'VERCEL_LIST_DNS_RECORDS',
      'VERCEL_LIST_DOMAINS',
      'VERCEL_LIST_PROJECTS',
      'VERCEL_LIST_TEAMS',
    ])
    expect([...VERCEL_WRITE_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'VERCEL_ADD_ENVIRONMENT_VARIABLE',
      'VERCEL_ADD_PROJECT_DOMAIN',
      'VERCEL_CANCEL_DEPLOYMENT',
      'VERCEL_CONNECT_BLOB_STORE',
      'VERCEL_CREATE_BLOB_STORE',
      'VERCEL_CREATE_DNS_RECORD',
      'VERCEL_CREATE_NEW_DEPLOYMENT',
      'VERCEL_CREATE_PROJECT2',
      'VERCEL_DELETE_DNS_RECORD',
      'VERCEL_DELETE_PROJECT_ENV',
      'VERCEL_EDIT_PROJECT_ENV',
      'VERCEL_REMOVE_PROJECT_DOMAIN',
      'VERCEL_REQUEST_PROMOTE',
      'VERCEL_REQUEST_ROLLBACK',
      'VERCEL_UPDATE_DNS_RECORD',
      'VERCEL_UPDATE_PROJECT_DOMAIN',
      'VERCEL_UPDATE_PROJECT2',
      'VERCEL_VERIFY_PROJECT_DOMAIN',
    ])
    for (const tool of VERCEL_WRITE_TOOLS) expect(VERCEL_READ_TOOLS.has(tool)).toBe(false)
    expect(VERCEL_TOOLS.size).toBe(VERCEL_READ_TOOLS.size + VERCEL_WRITE_TOOLS.size)
  })

  test.each([
    ['VERCEL_GET_DEPLOYMENT', { idOrUrl: 'dpl_Abc123', teamId: 'team_Abc123' }],
    ['VERCEL_CREATE_PROJECT2', { name: 'demo-app', framework: 'nextjs' }],
    [
      'VERCEL_CREATE_NEW_DEPLOYMENT',
      {
        name: 'demo-app',
        target: 'production',
        gitSource: { type: 'github', repoId: 123, ref: 'main' },
      },
    ],
    ['VERCEL_ADD_PROJECT_DOMAIN', { idOrName: 'demo-app', name: 'app.example.com' }],
    [
      'VERCEL_ADD_ENVIRONMENT_VARIABLE',
      {
        idOrName: 'demo-app',
        key: 'API_URL',
        value: 'https://api.example.com',
        type: 'plain',
        target: ['preview'],
      },
    ],
    ['VERCEL_CREATE_BLOB_STORE', { name: 'demo-assets', access: 'public', region: 'iad1' }],
    ['VERCEL_CONNECT_BLOB_STORE', { storeId: 'store_123', projectId: 'prj_123' }],
  ])('passes typed arguments through for %s', (tool, args) => {
    expect(vercelToolArguments(tool, args)).toEqual(args)
  })

  test.each([
    ['VERCEL_GET_DEPLOYMENT', {}],
    ['VERCEL_GET_DEPLOYMENT', { idOrUrl: '../v1/env' }],
    ['VERCEL_GET_DEPLOYMENTS', { limit: 1000 }],
    ['VERCEL_GET_AUTH_USER', { user: 'someone-else' }],
    ['VERCEL_UPDATE_PROJECT2', { idOrName: 'demo-app', ssoProtection: null }],
    ['VERCEL_UPDATE_PROJECT2', { idOrName: 'demo-app', passwordProtection: null }],
    [
      'VERCEL_ADD_ENVIRONMENT_VARIABLE',
      { idOrName: 'demo-app', key: 'K', value: 'V', type: 'plain', target: [] },
    ],
  ])('refuses invalid or disallowed arguments for %s: %j', (tool, args) => {
    expect(() => vercelToolArguments(tool, args)).toThrow()
  })

  test.each([
    // Env-var reads & secret/token tools (F1)
    'VERCEL_GET_PROJECT_ENV',
    'VERCEL_GET_SHARED_ENV_VAR',
    'VERCEL_GET_SHARED_ENV_VARIABLES',
    'VERCEL_FILTER_PROJECT_ENVS',
    'VERCEL_LIST_ENV_VARIABLES',
    'VERCEL_PULL_ENVIRONMENT_VARIABLES',
    'VERCEL_CREATE_AUTH_TOKEN',
    'VERCEL_DELETE_AUTH_TOKEN',
    'VERCEL_CREATE_EDGE_CONFIG_TOKEN',
    'VERCEL_EXECUTE_SANDBOX_COMMAND',
    'VERCEL_WRITE_SESSION_FILES',
    'VERCEL_UPDATE_PROJECT_PROTECTION_BYPASS',
    'VERCEL_CREATE_WEBHOOK',
    'VERCEL_GET_ALL_LOG_DRAINS',
    'VERCEL_GET_EDGE_CONFIG_ITEM',
    'VERCEL_DOWNLOAD_ARTIFACT',
    'VERCEL_DOWNLOAD_REGISTRY_BLOB',
    'VERCEL_CREATE_INTEGRATION_STORE_DIRECT',
    // Membership & transfer tools (F2)
    'VERCEL_INVITE_USER_TO_TEAM',
    'VERCEL_UPDATE_TEAM_MEMBER',
    'VERCEL_REMOVE_TEAM_MEMBER',
    'VERCEL_ADD_PROJECT_MEMBER',
    'VERCEL_CREATE_ACCESS_GROUP',
    'VERCEL_CREATE_PROJECT_TRANSFER_REQUEST',
    // Billing & irreversible deletion tools (F3)
    'VERCEL_BUY_DOMAINS',
    'VERCEL_BUY_SINGLE_DOMAIN',
    'VERCEL_TRANSFER_IN_DOMAIN',
    'VERCEL_DELETE_PROJECT',
    'VERCEL_DELETE_DOMAIN',
    'VERCEL_DELETE_DEPLOYMENT',
    'VERCEL_DELETE_STORAGE_STORES_BLOB_BY_ID',
    'VERCEL_REQUEST_DELETE_USER',
    'VERCEL_DELETE_CONFIGURATION',
  ])('refuses unapproved tool %s before any Composio request', async (tool) => {
    expect(VERCEL_TOOLS.has(tool)).toBe(false)
    await expect(
      executeVercelTool('ca_x', 'u', tool, {}, { writeEnabled: true }),
    ).rejects.toMatchObject({ status: 400, code: 'vercel_tool_not_allowed' })
  })

  test('refuses write tools on legacy read-only bindings (writeEnabled false/omitted)', async () => {
    await expect(
      executeVercelTool('ca_x', 'u', 'VERCEL_CREATE_PROJECT2', { name: 'demo' }),
    ).rejects.toMatchObject({ status: 403, code: 'vercel_write_not_enabled' })
    await expect(
      executeVercelTool(
        'ca_x',
        'u',
        'VERCEL_CREATE_PROJECT2',
        { name: 'demo' },
        { writeEnabled: false },
      ),
    ).rejects.toMatchObject({ status: 403, code: 'vercel_write_not_enabled' })
  })
})

const INVALID_TOKEN_ERROR =
  'Failed to list projects (403). Response: {"error":{"code":"forbidden","message":"Not authorized","invalidToken":true}}'
const PERMISSION_ERROR =
  "Failed to list teams (403). Response: You don't have permission to list teams"

describe('vercelPermissionDenied', () => {
  test('recognizes a 403 permission failure', () => {
    expect(vercelPermissionDenied(PERMISSION_ERROR)).toBe(true)
  })
  test.each([['{"status":404}'], ['not json'], [undefined]])('ignores %j', (error) => {
    expect(vercelPermissionDenied(error)).toBe(false)
  })
})

describe('vercelTokenRevoked', () => {
  test('recognizes a revoked token', () => {
    expect(vercelTokenRevoked('{"status":401,"err":"Invalid token"}')).toBe(true)
  })
  test('recognizes the Composio string embedding an invalidToken 403', () => {
    expect(vercelTokenRevoked(INVALID_TOKEN_ERROR)).toBe(true)
  })
  test.each([
    ['{"status":403,"err":"Forbidden"}'],
    [PERMISSION_ERROR],
    ['{"status":404}'],
    ['not json'],
    [undefined],
  ])('treats %j as an ordinary failed call', (error) => {
    expect(vercelTokenRevoked(error)).toBe(false)
  })
})

describe('vercelUser', () => {
  test('reads the profile', () => {
    expect(vercelUser({ user: { id: 'u1', username: 'ada', email: 'ada@example.com' } })).toEqual({
      handle: 'ada',
      email: 'ada@example.com',
    })
  })
  test('falls back when the handle is missing', () => {
    expect(vercelUser({ id: '123' })).toEqual({ handle: '123', email: null })
  })
  test('rejects a profile without an id', () => {
    expect(() => vercelUser({ username: 'x' })).toThrow()
    expect(() => vercelUser(null)).toThrow()
  })
})

describe('deprecated field rejection and response sanitization', () => {
  test('rejects deprecated publicSource on project create and update', () => {
    expect(() =>
      vercelToolArguments('VERCEL_CREATE_PROJECT2', { name: 'demo', publicSource: true }),
    ).toThrow()
    expect(() =>
      vercelToolArguments('VERCEL_UPDATE_PROJECT2', { idOrName: 'prj_123', publicSource: false }),
    ).toThrow()
  })

  test('strips value and decrypted from env write responses', () => {
    for (const tool of [
      'VERCEL_ADD_ENVIRONMENT_VARIABLE',
      'VERCEL_EDIT_PROJECT_ENV',
      'VERCEL_DELETE_PROJECT_ENV',
    ]) {
      expect(
        sanitizeVercelToolData(tool, {
          id: 'env_1',
          key: 'API_KEY',
          target: ['preview'],
          type: 'encrypted',
          value: 'fixture-secret',
          decrypted: true,
        }),
      ).toEqual({
        id: 'env_1',
        key: 'API_KEY',
        target: ['preview'],
        type: 'encrypted',
      })
    }
    expect(
      sanitizeVercelToolData('VERCEL_ADD_ENVIRONMENT_VARIABLE', {
        created: [{ id: 'env_2', key: 'TOKEN', value: 'raw', decrypted: false }],
      }),
    ).toEqual({
      created: [{ id: 'env_2', key: 'TOKEN' }],
    })
  })

  test('strips protectionBypass and env from project responses', () => {
    for (const tool of ['VERCEL_GET_PROJECT', 'VERCEL_CREATE_PROJECT2', 'VERCEL_UPDATE_PROJECT2']) {
      expect(
        sanitizeVercelToolData(tool, {
          id: 'prj_123',
          name: 'demo',
          protectionBypass: { secretKey: { scope: 'automation-bypass' } },
          env: [{ key: 'DB_URL', value: 'postgres://fixture' }],
        }),
      ).toEqual({ id: 'prj_123', name: 'demo' })
    }
    expect(
      sanitizeVercelToolData('VERCEL_LIST_PROJECTS', {
        projects: [{ id: 'prj_123', name: 'demo', protectionBypass: { k: {} }, env: [] }],
      }),
    ).toEqual({ projects: [{ id: 'prj_123', name: 'demo' }] })
  })
})
