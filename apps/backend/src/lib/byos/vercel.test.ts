import { describe, expect, test } from 'bun:test'

import { vercelUser } from '@/routes/vercel-app'

import { executeVercelTool, isVercelToolAllowed, vercelTokenRevoked } from './vercel'

describe('Vercel tool security policy', () => {
  test.each([
    'VERCEL_GET_AUTH_USER',
    'VERCEL_LIST_TEAMS',
    'VERCEL_LIST_PROJECTS',
    'VERCEL_GET_PROJECT',
    'VERCEL_CREATE_PROJECT2',
    'VERCEL_UPDATE_PROJECT2',
    'VERCEL_GET_DEPLOYMENTS',
    'VERCEL_GET_DEPLOYMENT',
    'VERCEL_GET_DEPLOYMENT_EVENTS2',
    'VERCEL_GET_RUNTIME_LOGS',
    'VERCEL_CREATE_NEW_DEPLOYMENT',
    'VERCEL_UPLOAD_FILE',
    'VERCEL_CANCEL_DEPLOYMENT',
    'VERCEL_REQUEST_PROMOTE',
    'VERCEL_REQUEST_ROLLBACK',
    'VERCEL_LIST_DOMAINS',
    'VERCEL_GET_PROJECT_DOMAINS',
    'VERCEL_ADD_PROJECT_DOMAIN',
    'VERCEL_VERIFY_PROJECT_DOMAIN',
    'VERCEL_ADD_ENVIRONMENT_VARIABLE',
    'VERCEL_EDIT_PROJECT_ENV',
    'VERCEL_DELETE_PROJECT_ENV',
    'VERCEL_GET_CUSTOM_ENVIRONMENT',
    'VERCEL_LIST_PROJECT_CUSTOM_ENVIRONMENTS',
    'VERCEL_CREATE_BLOB_STORE',
    'VERCEL_CONNECT_BLOB_STORE',
    'VERCEL_GET_STORAGE_STORE',
  ])('allows %s', (tool) => {
    expect(isVercelToolAllowed(tool)).toBe(true)
  })

  test.each([
    'vercel_get_auth_user',
    'CANVA_LIST_USER_DESIGNS',
    'VERCEL_',
    '../VERCEL_GET_PROJECT',
    'VERCEL_GET_PROJECT/../env',
  ])('refuses invalid tool slug %s with 400 before any request', async (tool) => {
    expect(isVercelToolAllowed(tool)).toBe(false)
    await expect(executeVercelTool('ca_x', 'u', tool, {})).rejects.toMatchObject({
      status: 400,
      code: 'vercel_invalid_tool',
    })
  })

  test.each([
    'VERCEL_GET_PROJECT_ENV',
    'VERCEL_GET_SHARED_ENV_VAR',
    'VERCEL_GET_SHARED_ENV_VARIABLES',
    'VERCEL_FILTER_PROJECT_ENVS',
    'VERCEL_LIST_ENV_VARIABLES',
    'VERCEL_PULL_ENVIRONMENT_VARIABLES',
    'VERCEL_GET_ENVIRONMENT_VARIABLES',
    'VERCEL_CREATE_AUTH_TOKEN',
    'VERCEL_DELETE_AUTH_TOKEN',
    'VERCEL_GET_AUTH_TOKEN',
    'VERCEL_LIST_AUTH_TOKENS',
    'VERCEL_CREATE_EDGE_CONFIG_TOKEN',
    'VERCEL_DELETE_EDGE_CONFIG_TOKENS',
    'VERCEL_GET_EDGE_CONFIG_TOKEN',
    'VERCEL_LIST_EDGE_CONFIG_TOKENS',
    'VERCEL_GET_OAUTH_CLIENT',
    'VERCEL_GET_SECRET',
    'VERCEL_REQUEST_DELETE_USER',
    'VERCEL_DELETE_CONFIGURATION',
  ])('blocks sensitive tool %s with 403 before any request', async (tool) => {
    expect(isVercelToolAllowed(tool)).toBe(false)
    await expect(executeVercelTool('ca_x', 'u', tool, {})).rejects.toMatchObject({
      status: 403,
      code: 'vercel_tool_not_allowed',
    })
  })
})

describe('vercelTokenRevoked', () => {
  test('recognizes a revoked token', () => {
    expect(vercelTokenRevoked('{"status":401,"err":"Invalid token"}')).toBe(true)
  })
  test.each([['{"status":403,"err":"Forbidden"}'], ['{"status":404}'], ['not json'], [undefined]])(
    'treats %j as an ordinary failed call',
    (error) => {
      expect(vercelTokenRevoked(error)).toBe(false)
    },
  )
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
