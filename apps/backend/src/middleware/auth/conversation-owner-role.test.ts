import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { encryptResendSecret } from '@/lib/byos/secrets'
import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'

import type { NuphosTeamRole } from '@/lib/identity'

process.env.RESEND_BYOK_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

const TEAM_ID = new ObjectId().toHexString()
const SENDER = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const SHARED = new ObjectId()
const PERSONAL = new ObjectId()

const roles = new Map<string, NuphosTeamRole>()

beforeEach(() => {
  roles.clear()
  roles.set(SENDER, 'EDITOR').set(OWNER, 'EDITOR')
})

const stamp = { updatedAt: new Date(), updatedBy: OWNER }

useIdentity({
  getTeamMembership: (userId: string) => {
    const role = roles.get(userId)

    return Promise.resolve(role ? { role, team: { id: TEAM_ID, name: 'Team' } } : null)
  },
} as never)

useModels({
  teamByosBindings: () => ({
    findOne: () =>
      Promise.resolve({
        _id: new ObjectId(TEAM_ID),
        resendIntegrations: [
          { id: SHARED, label: 'Team mail', access: { memberAllowList: ['*'], ...stamp } },
          {
            id: PERSONAL,
            label: 'My mail',
            access: { memberAllowList: [OWNER], ownerUserId: OWNER, ...stamp },
          },
        ].map((binding) => ({
          ...binding,
          permission: 'sending_access',
          encryptedApiKey: encryptResendSecret('re_fixture'),
        })),
      }),
  }),
} as never)

useAgentSessionsShared({
  getAgentCredentialAccess: () =>
    Promise.resolve({ resendIntegrationIds: [SHARED.toHexString(), PERSONAL.toHexString()] }),
} as never)

const { requireTeamMember } = await import('./core')
const { resendScoped } = await import('@/routes/agent-sessions/resend-sentry')

/** Asks for a connector's credentials the way a conversation does. */
async function ask(sender: string, owner: string, binding: ObjectId) {
  const app = new Hono()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    const ctx = c as unknown as { set: (key: string, value: unknown) => void }

    ctx.set('userId', sender)
    ctx.set('agent', { userId: sender, sessionId: 's', conversationOwnerUserId: owner })
    await next()
  })
  app.use('/teams/:teamId/*', requireTeamMember() as never)
  app.route('/teams/:teamId/resend-integrations/:integrationId', resendScoped.mount() as never)
  const response = await app.request(
    `/teams/${TEAM_ID}/resend-integrations/${binding.toHexString()}/credentials`,
  )
  const body = (await response.json()) as { error?: { code: string } }

  return response.status === 200 ? 200 : body.error?.code
}

const REFUSED = 'resend_integration_access_denied'

describe('a shared connector in a conversation', () => {
  for (const [sender, owner, expected] of [
    ['ADMINISTRATOR', 'EDITOR', 200],
    ['EDITOR', 'ADMINISTRATOR', 200],
    ['EDITOR', 'EDITOR', 200],
    ['ADMINISTRATOR', 'VIEWER', REFUSED],
    ['EDITOR', 'VIEWER', REFUSED],
    ['VIEWER', 'EDITOR', REFUSED],
    ['EDITOR', undefined, REFUSED],
  ] as const) {
    test(`sender ${sender}, owner ${owner ?? 'no longer in the team'}: ${String(expected)}`, async () => {
      roles.set(SENDER, sender)
      if (owner) roles.set(OWNER, owner)
      else roles.delete(OWNER)

      expect(await ask(SENDER, OWNER, SHARED)).toBe(expected)
    })
  }

  test("follows the owner's role as it changes", async () => {
    expect(await ask(SENDER, OWNER, SHARED)).toBe(200)
    roles.set(OWNER, 'VIEWER')
    expect(await ask(SENDER, OWNER, SHARED)).toBe(REFUSED)
    roles.set(OWNER, 'EDITOR')
    expect(await ask(SENDER, OWNER, SHARED)).toBe(200)
  })
})

describe('a personal connector in a conversation', () => {
  test('works for its owner in their own conversation, whatever their role', async () => {
    for (const role of ['ADMINISTRATOR', 'EDITOR', 'VIEWER'] as const) {
      roles.set(OWNER, role)
      expect(await ask(OWNER, OWNER, PERSONAL)).toBe(200)
    }
  })

  test("is not found by another member, in the owner's conversation too", async () => {
    expect(await ask(SENDER, OWNER, PERSONAL)).toBe('resend_integration_not_bound')
  })
})
