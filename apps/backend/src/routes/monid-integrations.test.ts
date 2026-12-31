import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { selectedProviders } from '@/lib/agent/credential-asks'
import { partitionCredentials } from '@/lib/claude-code-preview/credential-listing'
import { errorHandler } from '@/lib/errors'
import { options as baseOptions } from '@/lib/test/credential-options-fixture'
import { useDb } from '@/lib/test/doubles/db'
import { useModels } from '@/lib/test/doubles/models'
import { allCredentialAccessFromOptions } from '@/routes/agent/credential-access'
import { renderAgentCredentialPrompt } from '@/routes/agent/credential-prompt'
import { selectionScopedConnectorBinding } from '@/routes/teams/conversation-connector-scope'

import { monidIntegrationsRoutes } from './monid-integrations'

import type * as dbActual from '@/lib/db'
import type { InputRequest } from '@/lib/agent/db/pending-decision'
import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { MonidIntegrationBinding } from '@/models'

const TEAM_ID = new ObjectId()
const OWNER_ID = 'user-owner'
const OTHER_ADMIN = 'user-admin'
const MEMBER_ID = 'user-member'

let vaultStore = new Set<string>()
let storedBindings: MonidIntegrationBinding[] = []

useDb({
  db: (() => ({
    collection: (name: string) => {
      if (name === 'vault_items') {
        return {
          findOne: async (query: { userId: string; name: string }) =>
            vaultStore.has(`${query.userId}:${query.name}`) ? { _id: 'v1' } : null,
        }
      }

      return { findOne: async () => null }
    },
  })) as unknown as typeof dbActual.db,
})

useModels({
  teamByosBindings: () =>
    ({
      findOne: async () => ({ _id: TEAM_ID, monidIntegrations: storedBindings }),
      updateOne: async (
        _filter: unknown,
        update: {
          $push?: { monidIntegrations?: MonidIntegrationBinding }
          $pull?: { monidIntegrations?: { id: ObjectId } }
        },
      ) => {
        if (update.$push?.monidIntegrations) {
          storedBindings.push(update.$push.monidIntegrations)

          return { matchedCount: 1, modifiedCount: 1 }
        }
        if (update.$pull?.monidIntegrations?.id) {
          const target = update.$pull.monidIntegrations.id
          const before = storedBindings.length

          storedBindings = storedBindings.filter((b) => !b.id.equals(target))

          return { matchedCount: 1, modifiedCount: before - storedBindings.length }
        }

        return { matchedCount: 1, modifiedCount: 0 }
      },
    }) as never,
})

function buildApp(userId: string, role: 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER' = 'ADMINISTRATOR') {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamId', TEAM_ID.toHexString() as VerifiedTeamId)
    c.set('userId', userId)
    c.set('teamRole', role)
    await next()
  })
  app.route('/', monidIntegrationsRoutes)

  return app.onError(errorHandler)
}

beforeEach(() => {
  vaultStore = new Set([`${OWNER_ID}:monid-work`])
  storedBindings = []
})

describe('monid-integrations routes (Vault-backed)', () => {
  test('binds a Vault-backed Monid key, enforces Vault existence, and stores no raw secret', async () => {
    const app = buildApp(OWNER_ID)

    const missing = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Work Monid', vaultItemName: 'does-not-exist' }),
    })

    expect(missing.status).toBe(400)
    const missingBody = (await missing.json()) as { error: { code: string } }

    expect(missingBody.error.code).toBe('vault_item_not_found')

    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Work Monid',
        vaultItemName: 'monid-work',
        share: { mode: 'private' },
      }),
    })

    expect(created.status).toBe(201)
    const body = await created.json()

    expect(body).toMatchObject({
      label: 'Work Monid',
      vaultOwnerUserId: OWNER_ID,
      vaultItemName: 'monid-work',
    })
    expect(storedBindings).toHaveLength(1)
    expect(Object.keys(storedBindings[0]!)).not.toContain('apiKey')
    expect(Object.keys(storedBindings[0]!)).not.toContain('encryptedApiKey')
  })

  test('enforces private access on list, detail, and disconnect', async () => {
    const ownerApp = buildApp(OWNER_ID)
    const created = await ownerApp.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Private Monid',
        vaultItemName: 'monid-work',
        share: { mode: 'private' },
      }),
    })
    const { id } = (await created.json()) as { id: string }

    // Another admin cannot see, read or delete the owner's private binding, and
    // is told it does not exist rather than that it is off limits.
    const otherAdmin = buildApp(OTHER_ADMIN, 'ADMINISTRATOR')
    const listOther = (await (await otherAdmin.request('/')).json()) as {
      integrations: unknown[]
    }

    expect(listOther.integrations).toEqual([])
    expect((await otherAdmin.request(`/${id}`)).status).toBe(404)
    expect((await otherAdmin.request(`/${id}`, { method: 'DELETE' })).status).toBe(404)

    // Non-admin member cannot create a binding.
    const member = buildApp(MEMBER_ID, 'EDITOR')
    const forbiddenCreate = await member.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Member Monid', vaultItemName: 'monid-work' }),
    })

    expect(forbiddenCreate.status).toBe(403)

    // Owner can read and disconnect.
    expect((await ownerApp.request(`/${id}`)).status).toBe(200)
    expect((await ownerApp.request(`/${id}`, { method: 'DELETE' })).status).toBe(204)
    expect(storedBindings).toHaveLength(0)
  })
  test('lets another member read a binding shared with the team', async () => {
    const ownerApp = buildApp(OWNER_ID)
    const created = await ownerApp.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Team Monid',
        vaultItemName: 'monid-work',
        share: { mode: 'team' },
      }),
    })
    const { id } = (await created.json()) as { id: string }
    const member = buildApp(MEMBER_ID, 'EDITOR')

    expect((await member.request(`/${id}`)).status).toBe(200)
    expect((await ownerApp.request(`/${id}`)).status).toBe(200)
  })
})

describe('Vault-backed Monid in credentials, prompt, scope, and asks', () => {
  test('coexists with managed Monid in list_credentials and prompt with clear precedence', () => {
    const integrationId = new ObjectId().toHexString()
    const options = {
      ...baseOptions,
      managedConnectors: [
        {
          id: 'monid' as const,
          label: 'Monid',
          status: 'included' as const,
          includedUsd: 5,
          spentUsd: 0.42,
          heldUsd: 0,
          resetsAt: '2027-01-01T00:00:00.000Z',
        },
      ],
      monidIntegrations: [
        {
          integrationId,
          label: 'Acme Monid',
          vaultOwnerUserId: OWNER_ID,
          vaultItemName: 'monid-acme',
        },
      ],
    }

    const both = partitionCredentials(
      { managedConnectorIds: ['monid'], monidIntegrationIds: [integrationId] },
      options,
    )

    expect(both.selected.filter((entry) => entry.provider === 'monid')).toEqual([
      expect.objectContaining({
        id: integrationId,
        label: 'Acme Monid (Vault: monid-acme)',
        usage: expect.stringContaining('Takes precedence over the included budget'),
      }),
      expect.objectContaining({ id: 'monid' }),
    ])

    const baseAccess = allCredentialAccessFromOptions(options, OWNER_ID)
    const prompt = renderAgentCredentialPrompt(
      { ...baseAccess, managedConnectorIds: ['monid'], monidIntegrationIds: [integrationId] },
      options,
      TEAM_ID.toHexString(),
    )

    expect(prompt).toContain('Monid accounts (your own API key in Nuphos Vault')
    expect(prompt).toContain(`vaultOwner=${OWNER_ID}; vaultItem=monid-acme`)
    expect(prompt).toContain('Managed connectors (included with your team plan')

    // Selecting either own Vault Monid or managed Monid answers a monid integration ask.
    const monidAsk: InputRequest = {
      id: 'req-monid-1',
      category: 'integration',
      question: 'Connect Monid to search data endpoints',
      providers: ['monid'],
      askedAt: new Date('2027-01-01T00:00:00.000Z'),
      status: 'open',
    }

    expect(selectedProviders(monidAsk, { monidIntegrationIds: [integrationId] })).toEqual(['monid'])

    // Conversation connector scope keeps /monid/* distinct from /monid-integrations/:id.
    expect(selectionScopedConnectorBinding('/monid/proxy/v1/run')).toEqual({
      collection: 'monid',
      bindingId: 'monid',
      key: 'managedConnectorIds',
    })
    expect(selectionScopedConnectorBinding(`/monid-integrations/${integrationId}`)).toEqual({
      collection: 'monid-integrations',
      bindingId: integrationId,
      key: 'monidIntegrationIds',
    })
  })
})
