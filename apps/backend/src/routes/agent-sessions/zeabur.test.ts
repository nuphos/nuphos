import { beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { AgentZeaburVars } from './shared'
import type { VerifiedTeamId } from '@/middleware/auth'
import type { BindingAccess } from '@/models'

const teamId = new ObjectId().toHexString()
const providerId = 'provider-1'
let selected: string[] = []
let bound = true
let decrypted = 0
const roles = new Map<string, 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER'>()

useIdentity({
  getTeamMembership: (userId) => {
    const role = roles.get(userId)

    return role ? { role } : null
  },
})
let access: BindingAccess | undefined

useByosAccount({
  listZeaburProviderBindings: () =>
    bound
      ? [
          {
            access,
            identities: [{ zeaburId: providerId, kind: 'team', name: 'Fixture' }],
            encryptedToken: {},
          },
        ]
      : [],
})
useByosSecrets({
  decryptZeaburToken: () => {
    decrypted += 1

    return 'fixture-token'
  },
})
useAgentSessionsShared({ getAgentCredentialAccess: () => ({ zeaburIds: selected }) })

const { zeaburScoped } = await import('./zeabur')
const { requireTeamMember } = await import('@/middleware/auth')

function request(sender = 'editor', owner = 'editor', path = '/credentials') {
  const app = new Hono<{ Variables: AgentZeaburVars }>()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId', teamId as VerifiedTeamId)
    c.set('userId', sender)
    c.set('agent', { userId: sender, conversationOwnerUserId: owner, sessionId: 'fixture' })
    await next()
  })
  app.use('/teams/:teamId/*', requireTeamMember())
  app.route('/teams/:teamId/zeabur-providers/:zeaburId', zeaburScoped.mount())

  return app.request(`/teams/${teamId}/zeabur-providers/${providerId}${path}`)
}

beforeEach(() => {
  selected = [providerId]
  bound = true
  access = undefined
  decrypted = 0
  roles.clear()
  roles.set('admin', 'ADMINISTRATOR')
  roles.set('editor', 'EDITOR')
  roles.set('viewer', 'VIEWER')
})

for (const sender of ['admin', 'editor']) {
  test(`vends selected credentials to ${sender} in an editor-owned conversation`, async () => {
    const response = await request(sender)

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ token: 'fixture-token' })
    expect(decrypted).toBe(1)
  })
}

for (const [sender, owner] of [
  ['viewer', 'admin'],
  ['admin', 'viewer'],
  ['missing', 'editor'],
] as const) {
  test(`refuses credentials for sender ${sender} and owner ${owner}`, async () => {
    expect((await request(sender, owner)).status).toBe(403)
    expect(decrypted).toBe(0)
  })
}

for (const path of ['/projects', '/servers']) {
  for (const [sender, owner] of [
    ['viewer', 'viewer'],
    ['viewer', 'admin'],
    ['admin', 'viewer'],
    ['missing', 'editor'],
  ] as const) {
    test(`refuses ${path} for sender ${sender} and owner ${owner}`, async () => {
      const upstream = spyOn(globalThis, 'fetch').mockImplementation((async () =>
        Response.json({ data: { projects: { edges: [] }, servers: [] } })) as never)

      try {
        const response = await request(sender, owner, path)

        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: { code: 'forbidden' } })
        expect(upstream).not.toHaveBeenCalled()
        expect(decrypted).toBe(0)
      } finally {
        upstream.mockRestore()
      }
    })
  }
}

test('refuses an unselected provider before decrypting', async () => {
  selected = []
  expect((await request()).status).toBe(403)
  expect(decrypted).toBe(0)
})

test('refuses an unselected provider before checking the role', async () => {
  selected = []
  const response = await request('viewer')

  expect(await response.json()).toMatchObject({
    error: { code: 'zeabur_provider_agent_access_denied' },
  })
})

test('refuses a provider that is no longer bound to the team', async () => {
  bound = false
  expect((await request()).status).toBe(404)
  expect(decrypted).toBe(0)
})

test('projects lists projects and servers lists servers', async () => {
  const upstream = spyOn(globalThis, 'fetch').mockImplementation((async () =>
    Response.json({ data: { projects: { edges: [] }, servers: [] } })) as never)

  try {
    const projects = await request('editor', 'editor', '/projects')
    const servers = await request('editor', 'editor', '/servers')

    expect(await projects.json()).toEqual({ projects: [] })
    expect(await servers.json()).toEqual({ servers: [] })
  } finally {
    upstream.mockRestore()
  }
})

test("a personal connection is only its owner's, in conversations too", async () => {
  access = {
    memberAllowList: ['admin'],
    ownerUserId: 'admin',
    updatedAt: new Date(),
    updatedBy: '',
  }

  expect((await request('admin', 'admin')).status).toBe(200)
  decrypted = 0
  expect((await request('editor', 'editor')).status).toBe(404)
  expect((await request('admin', 'editor')).status).toBe(403)
  expect((await request('editor', 'admin')).status).toBe(404)
  expect(decrypted).toBe(0)
})
