import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { createBinderOnlyAccess } from '@/lib/byos/access'

import { installSupabaseHarness, MEMBER, TEAM, app, s, start } from './supabase-app-testing'
import { persistSupabaseBinding, publicView } from './supabase-integrations'

import type { SupabaseIntegrationBinding } from '@/models'

installSupabaseHarness()
const draft = {
  supabaseOrgId: 'supabase-org',
  handle: 'Fixture',
  email: null,
  authorizedBy: MEMBER,
  composioAccountId: 'ca_fixture',
  composioUserId: `${TEAM.toHexString()}:${MEMBER}`,
}
const cancel = (state: string) =>
  app().request(`/supabase-integrations/start-oauth/${state}`, { method: 'DELETE' })

describe('Supabase authorization cancel', () => {
  test('cancel removes the pending connection and prevents late approval', async () => {
    const { state } = await start()

    expect((await cancel(state)).status).toBe(204)
    await app().request(`/supabase-app/setup?state=${state}&status=success`)
    expect(s.staged).toHaveLength(0)
    expect(s.deleted).toEqual(['/api/v3.1/connected_accounts/ca_fixture'])
  })
  test('cancel after the browser step discards the staged grant and its connection', async () => {
    const { state } = await start()

    await app().request(`/supabase-app/setup?state=${state}&status=success`)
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

describe('Supabase bindings', () => {
  test('reconnecting preserves the selected binding and explicit ACL', async () => {
    const first = await persistSupabaseBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))

    s.stored[0]!.access!.memberAllowList = ['chosen-member']
    const second = await persistSupabaseBinding(
      TEAM,
      { ...draft, composioAccountId: 'ca_reconnected' },
      createBinderOnlyAccess(MEMBER),
    )

    expect(second.binding_id).toBe(first.binding_id)
    expect(s.stored).toHaveLength(1)
    expect(s.stored[0]!.access!.memberAllowList).toEqual(['chosen-member'])
    expect(s.stored[0]!.writeEnabled).toBe(false)
    expect(s.calls).toContain('/api/v3.1/connected_accounts/ca_fixture')
  })
  test('a new binding is read-only unless write consent is sent', async () => {
    await persistSupabaseBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))
    expect(s.stored[0]!.writeEnabled).toBe(false)
    s.stored.length = 0
    await persistSupabaseBinding(
      TEAM,
      { ...draft, writeEnabled: true },
      createBinderOnlyAccess(MEMBER),
    )
    expect(s.stored[0]!.writeEnabled).toBe(true)
  })
  test('reconnecting keeps the existing write setting unless consent is sent', async () => {
    await persistSupabaseBinding(
      TEAM,
      { ...draft, writeEnabled: true },
      createBinderOnlyAccess(MEMBER),
    )
    await persistSupabaseBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))
    expect(s.stored[0]!.writeEnabled).toBe(true)
    s.stored[0]!.writeEnabled = false
    await persistSupabaseBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))
    expect(s.stored[0]!.writeEnabled).toBe(false)
    await persistSupabaseBinding(
      TEAM,
      { ...draft, writeEnabled: true },
      createBinderOnlyAccess(MEMBER),
    )
    expect(s.stored[0]!.writeEnabled).toBe(true)
  })
  test('public metadata does not expose the Composio connection or credentials', () => {
    const view = publicView({
      id: new ObjectId(),
      label: 'Fixture',
      supabaseOrgId: 'org',
      handle: 'fixture',
      email: null,
      authorizedBy: MEMBER,
      createdAt: new Date(),
      composioAccountId: 'ca_private',
      composioUserId: 'private-user',
    } as SupabaseIntegrationBinding)

    expect(view.writeEnabled).toBe(false)
    expect(JSON.stringify(view)).not.toContain('ca_private')
    expect(JSON.stringify(view)).not.toContain('private-user')
  })
})

describe('Supabase write consent on start', () => {
  const staged = async (body?: object) => {
    const { state } = await start(body)

    await app().request(`/supabase-app/setup?state=${state}&status=success`)

    return s.staged[0]!.binding as { writeEnabled?: boolean }
  }
  test('a start request without writeConsent stages a read-only draft', async () => {
    expect((await staged()).writeEnabled).toBeUndefined()
  })
  test('writeConsent: true stages a write-enabled draft', async () => {
    expect((await staged({ writeConsent: true })).writeEnabled).toBe(true)
  })
})

describe('Supabase disconnect', () => {
  async function bound() {
    const { binding_id } = await persistSupabaseBinding(
      TEAM,
      { ...draft, composioAccountId: 'ca_bound' },
      createBinderOnlyAccess(MEMBER),
    )

    s.deleted = []

    return (id = binding_id) => app().request(`/supabase-integrations/${id}`, { method: 'DELETE' })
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
  test('a reconnect that lands before the pull keeps the new binding and its connection', async () => {
    const disconnect = await bound()

    s.beforePull = async () => {
      s.beforePull = undefined
      await persistSupabaseBinding(
        TEAM,
        { ...draft, composioAccountId: 'ca_reconnected' },
        createBinderOnlyAccess(MEMBER),
      )
      s.deleted = []
    }
    expect((await disconnect()).status).toBe(409)
    expect(s.stored.map((b) => b.composioAccountId)).toEqual(['ca_reconnected'])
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
