import { describe, expect, test } from 'bun:test'

import { VERCEL_TOOLS } from './vercel'
import { vercelRestRequest } from './vercel-rest'

describe('Vercel tool to REST mapping', () => {
  test('covers every allow-listed tool', () => {
    for (const tool of VERCEL_TOOLS) {
      expect(() => vercelRestRequest(tool, {}, null)).not.toThrow(/Unsupported/u)
    }
  })

  test('puts path ids in the path, filters in the query, and the rest in the body', () => {
    expect(
      vercelRestRequest(
        'VERCEL_GET_DEPLOYMENTS',
        { projectId: 'prj_1', limit: 5, target: 'production' },
        'team_1',
      ),
    ).toEqual({
      method: 'GET',
      path: '/v6/deployments?teamId=team_1&projectId=prj_1&limit=5&target=production',
      body: undefined,
    })
    expect(
      vercelRestRequest(
        'VERCEL_ADD_ENVIRONMENT_VARIABLE',
        {
          idOrName: 'my app',
          key: 'K',
          value: 'v',
          type: 'plain',
          target: ['preview'],
          upsert: true,
        },
        null,
      ),
    ).toEqual({
      method: 'POST',
      path: '/v10/projects/my%20app/env?upsert=true',
      body: JSON.stringify({ key: 'K', value: 'v', type: 'plain', target: ['preview'] }),
    })
    expect(
      vercelRestRequest(
        'VERCEL_REQUEST_ROLLBACK',
        { team_id: 't2', project_id: 'p', deployment_id: 'd' },
        't1',
      ),
    ).toMatchObject({ method: 'POST', path: '/v1/projects/p/rollback/d?teamId=t2' })
    expect(
      vercelRestRequest(
        'VERCEL_DELETE_PROJECT_ENV',
        { idOrName: 'p', id: 'e', customEnvironmentId: 'c' },
        null,
      ),
    ).toEqual({
      method: 'DELETE',
      path: '/v9/projects/p/env/e?customEnvironmentId=c',
      body: undefined,
    })
  })

  test('sends rollback description in the query and leaves user and teams unscoped', () => {
    expect(
      vercelRestRequest(
        'VERCEL_REQUEST_ROLLBACK',
        { project_id: 'p', deployment_id: 'd', description: 'bad deploy' },
        null,
      ),
    ).toMatchObject({ path: '/v1/projects/p/rollback/d?description=bad+deploy', body: '{}' })
    expect(vercelRestRequest('VERCEL_LIST_TEAMS', {}, 'team_1').path).toBe('/v2/teams')
  })

  test('keeps an explicit team or slug instead of the installation team', () => {
    expect(vercelRestRequest('VERCEL_LIST_PROJECTS', {}, 'team_1').path).toBe(
      '/v10/projects?teamId=team_1',
    )
    expect(vercelRestRequest('VERCEL_LIST_DOMAINS', { slug: 'acme' }, 'team_1').path).toBe(
      '/v5/domains?slug=acme',
    )
  })
})
