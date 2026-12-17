import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { createBinderOnlyAccess } from '@/lib/byos/access'

import { installVercelHarness, MEMBER, TEAM, app, s, start } from './vercel-app-testing'
import { persistVercelBinding, publicView } from './vercel-integrations'

import type { VercelIntegrationBinding } from '@/models'

installVercelHarness()
const draft = {
  handle: 'Fixture',
  email: null,
  authorizedBy: MEMBER,
  composioAccountId: 'ca_fixture',
  composioUserId: `${TEAM.toHexString()}:${MEMBER}`,
}
const cancel = (state: string) =>
  app().request(`/vercel-integrations/start-oauth/${state}`, { method: 'DELETE' })

describe('Vercel authorization cancel', () => {
  test('cancel removes the pending connection and prevents late approval', async () => {
    const { state } = await start()

    expect((await cancel(state)).status).toBe(204)
    await app().request(`/vercel-app/setup?state=${state}&status=success`)
    expect(s.staged).toHaveLength(0)
    expect(s.deleted).toEqual(['/api/v3.1/connected_accounts/ca_fixture'])
  })
  test('cancel after the browser step discards the staged grant and its connection', async () => {
    const { state } = await start()

    await app().request(`/vercel-app/setup?state=${state}&status=success`)
    expect(s.staged).toHaveLength(1)
    expect((await cancel(state)).status).toBe(204)
    expect(s.staged).toHaveLength(0)
    expect(s.deleted).toEqual(['/api/v3.1/connected_accounts/ca_fixture'])
  })
  test('cancel leaves a staged grant of another provider alone', async () => {
    s.staged.push({
      _id: 'other-state',
      provider: 'trello',
      binding: { composioAccountId: 'ca_x' },
    })
    expect((await cancel('other-state')).status).toBe(204)
    expect(s.staged).toHaveLength(1)
    expect(s.deleted).toHaveLength(0)
  })
})

describe('Vercel bindings', () => {
  test('a second grant by the same Vercel user keeps the first connection', async () => {
    const first = await persistVercelBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))
    const second = await persistVercelBinding(
      TEAM,
      { ...draft, composioAccountId: 'ca_other_scope' },
      createBinderOnlyAccess(MEMBER),
    )

    expect(second.binding_id).not.toBe(first.binding_id)
    expect(s.stored.map((binding) => binding.composioAccountId)).toEqual([
      'ca_fixture',
      'ca_other_scope',
    ])
    expect(s.calls).not.toContain('/api/v3.1/connected_accounts/ca_fixture')
    expect(second.account_name).toMatch(/^Fixture · \d{4}-\d{2}-\d{2}$/u)
  })

  test('public metadata does not expose the Composio connection or credentials', () => {
    const view = publicView({
      id: new ObjectId(),
      label: 'Fixture',
      handle: 'fixture',
      email: null,
      authorizedBy: MEMBER,
      createdAt: new Date(),
      composioAccountId: 'ca_private',
      composioUserId: 'private-user',
    } as VercelIntegrationBinding)

    expect(JSON.stringify(view)).not.toContain('ca_private')
    expect(JSON.stringify(view)).not.toContain('private-user')
    expect(view.writeEnabled).toBe(false)
  })

  test('newly persisted bindings are read-only unless write consent is sent', async () => {
    await persistVercelBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))
    expect(s.stored.at(-1)?.writeEnabled).toBe(false)
    await persistVercelBinding(
      TEAM,
      { ...draft, writeEnabled: true },
      createBinderOnlyAccess(MEMBER),
    )
    const latest = s.stored.at(-1)

    expect(latest?.writeEnabled).toBe(true)
    expect(latest ? publicView(latest).writeEnabled : false).toBe(true)
  })
})

describe('Vercel write consent on start', () => {
  const staged = async (body?: object) => {
    const { state } = await start(body)

    await app().request(`/vercel-app/setup?state=${state}&status=success`)

    return s.staged[0]!.binding as { writeEnabled?: boolean }
  }
  test('a start request without writeConsent stages a read-only draft', async () => {
    expect((await staged()).writeEnabled).toBeUndefined()
  })
  test('writeConsent: true stages a write-enabled draft', async () => {
    expect((await staged({ writeConsent: true })).writeEnabled).toBe(true)
  })
})

describe('Vercel disconnect', () => {
  async function bound() {
    const { binding_id } = await persistVercelBinding(
      TEAM,
      { ...draft, composioAccountId: 'ca_bound' },
      createBinderOnlyAccess(MEMBER),
    )

    s.deleted = []

    return (id = binding_id) => app().request(`/vercel-integrations/${id}`, { method: 'DELETE' })
  }

  test('removes the binding and then its Composio connection', async () => {
    const disconnect = await bound()

    expect((await disconnect()).status).toBe(204)
    expect(s.stored).toHaveLength(0)
    expect(s.deleted).toEqual(['/api/v3.1/connected_accounts/ca_bound'])
  })
  test('a disconnect that loses to an access change keeps the Composio connection', async () => {
    const disconnect = await bound()

    s.accessChanged = true
    expect((await disconnect()).status).toBe(409)
    expect(s.stored).toHaveLength(1)
    expect(s.deleted).toEqual([])
  })
  test('a Composio failure after the binding is gone still disconnects', async () => {
    const disconnect = await bound()

    s.cleanupFails = true
    const response = await disconnect()

    expect(response.status).toBe(204)
    expect(s.stored).toHaveLength(0)
    expect(s.deleted).toHaveLength(1)
  })
})
