import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useModels } from '@/lib/test/doubles/models'

const TEAM_ID = new ObjectId()
const USER_ID = new ObjectId().toHexString()
const BINDING_ID = new ObjectId()
const shared = { memberAllowList: ['*'], updatedAt: new Date(), updatedBy: USER_ID }
const CLOUDFLARE_ID = 'a'.repeat(32)
const OWNER_ID = new ObjectId().toHexString()
// Shared with specific people, so the member sees it, but they are not on the list.
const sharedWithOthers = {
  memberAllowList: [OWNER_ID, new ObjectId().toHexString()],
  ownerUserId: OWNER_ID,
  updatedAt: new Date(),
  updatedBy: OWNER_ID,
}

useModels({
  teamByosBindings: () => ({
    findOne: () =>
      Promise.resolve({
        _id: TEAM_ID,
        linodeAccounts: [{ id: BINDING_ID, label: 'Linode', access: shared }],
        hetznerAccounts: [{ id: BINDING_ID, label: 'Hetzner', access: shared }],
        tailscaleClients: [{ id: BINDING_ID, label: 'Tailnet', clientId: 'c', access: shared }],
        cloudflareAccounts: [
          { accountId: CLOUDFLARE_ID, accountName: 'Cloudflare', access: sharedWithOthers },
        ],
      }),
  }),
})

useAgentSessionsShared({
  getAgentCredentialAccess: () =>
    Promise.resolve({
      linodeAccountIds: [BINDING_ID.toHexString()],
      hetznerAccountIds: [BINDING_ID.toHexString()],
      tailscaleClientIds: [BINDING_ID.toHexString()],
      cloudflareAccountIds: [CLOUDFLARE_ID],
    }),
})

const { cloudflareScoped, linodeScoped, hetznerScoped } =
  await import('@/routes/agent-sessions/cloud-accounts')
const { tailscaleScoped } = await import('@/routes/agent-sessions/tailscale')

async function requestAs(
  role: string,
  scoped: Hono<never>,
  param: string,
  id = BINDING_ID.toHexString(),
) {
  const outer = new Hono()

  outer.onError(errorHandler)
  outer.use('*', async (c, next) => {
    const ctx = c as unknown as { set: (key: string, value: unknown) => void }

    ctx.set('teamId', TEAM_ID.toHexString())
    ctx.set('teamRole', role)
    ctx.set('userId', USER_ID)
    ctx.set('agent', { userId: USER_ID, sessionId: 's-1' })
    await next()
  })
  outer.route(`/:${param}`, scoped)
  const res = await outer.request(`/${id}/credentials`)
  const body = (await res.json()) as { error?: { code: string; message: string } }

  return { status: res.status, ...body.error }
}

// The binding is selected, so "not enabled for this agent session" would send
// the agent to the credential selector, which cannot help a Viewer.
describe('a selected shared binding refused by the member gate', () => {
  test('Linode', async () => {
    expect(await requestAs('VIEWER', linodeScoped as never, 'accountId')).toMatchObject({
      status: 403,
      code: 'linode_account_agent_access_denied',
      message: 'You are not allowed to use this Linode account binding',
    })
  })

  test('Hetzner', async () => {
    expect(await requestAs('VIEWER', hetznerScoped as never, 'accountId')).toMatchObject({
      status: 403,
      code: 'hetzner_account_agent_access_denied',
      message: 'You are not allowed to use this Hetzner account binding',
    })
  })

  test('Tailscale', async () => {
    expect(await requestAs('VIEWER', tailscaleScoped as never, 'clientId')).toMatchObject({
      status: 403,
      code: 'tailscale_client_agent_access_denied',
      message: 'You are not allowed to use this Tailscale OAuth client binding',
    })
  })
})

// Cloudflare checks the list alone, so an Editor who is not on it reaches this gate.
test('Cloudflare refuses a selected account shared with other members', async () => {
  expect(
    await requestAs('EDITOR', cloudflareScoped as never, 'accountId', CLOUDFLARE_ID),
  ).toMatchObject({
    status: 403,
    code: 'cloudflare_account_agent_access_denied',
    message: 'You are not allowed to use this Cloudflare account binding',
  })
})
