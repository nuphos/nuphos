import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import {
  registerCloudflareAccountRoutes,
  registerCloudflareAdminRoutes,
} from '@/routes/cloudflare-accounts/account'
import { createRouter } from '@/routes/registry/router'

import { bindingAccessPrincipals } from './binding-access'
import { requireCloudflareMemberAccess } from './providers'

import type { AgentRef } from '@/lib/agents/identity'
import type { CloudflareAccountVariables } from '@/middleware/auth'

type Caller = {
  role?: 'ADMINISTRATOR' | 'EDITOR'
  userId: string
  conversationAgent?: AgentRef
  conversationMayUseShared?: boolean
}

function app(memberAllowList: string[] | undefined, caller: Caller) {
  const scoped = new Hono<{ Variables: CloudflareAccountVariables }>()

  scoped.use('*', async (c, next) => {
    c.set('teamRole', caller.role ?? 'EDITOR')
    c.set('userId', caller.userId)
    if (caller.conversationAgent) {
      ;(c as unknown as { set(key: string, value: AgentRef): void }).set(
        'conversationAgent',
        caller.conversationAgent,
      )
    }
    if (caller.conversationMayUseShared !== undefined) {
      c.set('conversationMayUseShared', caller.conversationMayUseShared)
    }
    c.set('cloudflareAccountId', 'a'.repeat(32))
    c.set('cloudflareAccountName', 'Acme')
    c.set('cloudflareBinding', {
      oauth: {},
      ...(memberAllowList ? { access: { memberAllowList } } : {}),
    } as never)
    await next()
  })
  const router = createRouter('/teams/:teamId/cloudflare-accounts/:accountId', scoped)

  registerCloudflareAdminRoutes(router)
  router.use(requireCloudflareMemberAccess())
  registerCloudflareAccountRoutes(router)

  return scoped.onError(errorHandler)
}

const principals = (vars: Record<string, unknown>) =>
  bindingAccessPrincipals({ var: vars } as never)

describe('bindingAccessPrincipals', () => {
  test('is the caller alone for a member session', () => {
    expect(principals({ userId: 'u1' })).toEqual(['u1'])
  })

  test('adds the sender and the owner of a conversation token', () => {
    const conversationAgent = { userId: 'u1', sessionId: 's', conversationOwnerUserId: 'owner' }

    expect(principals({ userId: 'u1', conversationAgent })).toEqual(['u1', 'owner'])
  })
})

describe('Cloudflare binding member list', () => {
  test('a binding without a list stays open to the team', async () => {
    expect((await app(undefined, { userId: 'u2' }).request('/credentials')).status).toBe(200)
  })

  test('refuses an editor who is not on the list', async () => {
    const response = await app(['u1'], { userId: 'u2' }).request('/credentials')

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({
      error: { code: 'cloudflare_account_access_denied' },
    })
  })

  test('serves an editor on the list', async () => {
    expect((await app(['u1'], { userId: 'u1' }).request('/credentials')).status).toBe(200)
  })

  test('refuses a conversation whose owner is not on the list, even when the sender is', async () => {
    const caller = {
      userId: 'u1',
      conversationAgent: { userId: 'u1', sessionId: 's', conversationOwnerUserId: 'u2' },
    }

    expect((await app(['u1'], caller).request('/credentials')).status).toBe(403)
    expect((await app(['u1', 'u2'], caller).request('/credentials')).status).toBe(403)
  })

  test("serves a shared binding only while the conversation owner's role allows it", async () => {
    const caller = {
      userId: 'u1',
      conversationAgent: { userId: 'u1', sessionId: 's', conversationOwnerUserId: 'u2' },
    }
    const status = async (conversationMayUseShared?: boolean) =>
      (await app(['*'], { ...caller, conversationMayUseShared }).request('/credentials')).status

    expect(await status(true)).toBe(200)
    expect(await status(false)).toBe(403)
    // No answer about the owner's role counts as a refusal.
    expect(await status()).toBe(403)
  })

  test("hides another member's personal binding from an admin", async () => {
    const response = await app(['u1'], { role: 'ADMINISTRATOR', userId: 'admin' }).request(
      '/access',
    )

    expect(response.status).toBe(403)
  })

  test('shows every member an older list of chosen members as shared', async () => {
    const response = await app(['u1', 'u2'], { userId: 'u3' }).request('/access')

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ memberAllowList: ['*'] })
  })

  test('lets no one use an older list of several members with no owner', async () => {
    for (const userId of ['u1', 'u2', 'u3']) {
      expect((await app(['u1', 'u2'], { userId }).request('/credentials')).status).toBe(403)
    }
  })

  test("refuses an admin another member's private binding", async () => {
    const admin = { role: 'ADMINISTRATOR' as const, userId: 'admin' }

    expect((await app(['u1'], admin).request('/credentials')).status).toBe(403)
  })

  test("gives an admin's conversation token no way into another member's private binding", async () => {
    const caller = {
      role: 'ADMINISTRATOR' as const,
      userId: 'admin',
      conversationAgent: { userId: 'admin', sessionId: 's' },
    }

    expect((await app(['u1'], caller).request('/credentials')).status).toBe(403)
  })
})
