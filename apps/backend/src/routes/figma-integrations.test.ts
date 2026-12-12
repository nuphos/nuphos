import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { createBinderOnlyAccess } from '@/lib/byos/access'

import { installFigmaHarness, MEMBER, TEAM, app, s, start } from './figma-app-testing'
import { persistFigmaBinding, publicView } from './figma-integrations'

import type { FigmaIntegrationBinding } from '@/models'

installFigmaHarness()
const draft = {
  figmaUserId: 'figma-user',
  handle: 'Fixture',
  email: null,
  authorizedBy: MEMBER,
  composioAccountId: 'ca_fixture',
  composioUserId: `${TEAM.toHexString()}:${MEMBER}`,
}
const cancel = (state: string) =>
  app().request(`/figma-integrations/start-oauth/${state}`, { method: 'DELETE' })

describe('Figma authorization cancel', () => {
  test('cancel removes the pending connection and prevents late approval', async () => {
    const { state } = await start()

    expect((await cancel(state)).status).toBe(204)
    await app().request(`/figma-app/setup?state=${state}&status=success`)
    expect(s.staged).toHaveLength(0)
    expect(s.deleted).toEqual(['/api/v3.1/connected_accounts/ca_fixture'])
  })
  test('cancel after the browser step discards the staged grant and its connection', async () => {
    const { state } = await start()

    await app().request(`/figma-app/setup?state=${state}&status=success`)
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

describe('Figma bindings', () => {
  test('reconnecting preserves the selected binding and explicit ACL', async () => {
    const first = await persistFigmaBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))

    s.stored[0]!.access!.memberAllowList = ['chosen-member']
    const second = await persistFigmaBinding(
      TEAM,
      { ...draft, composioAccountId: 'ca_reconnected' },
      createBinderOnlyAccess(MEMBER),
    )

    expect(second.binding_id).toBe(first.binding_id)
    expect(s.stored).toHaveLength(1)
    expect(s.stored[0]!.access!.memberAllowList).toEqual(['chosen-member'])
    expect(s.calls).toContain('/api/v3.1/connected_accounts/ca_fixture')
  })
  test('public metadata does not expose the Composio connection or credentials', () => {
    const view = publicView({
      id: new ObjectId(),
      label: 'Fixture',
      figmaUserId: 'user',
      handle: 'fixture',
      email: null,
      authorizedBy: MEMBER,
      createdAt: new Date(),
      composioAccountId: 'ca_private',
      composioUserId: 'private-user',
    } as FigmaIntegrationBinding)

    expect(JSON.stringify(view)).not.toContain('ca_private')
    expect(JSON.stringify(view)).not.toContain('private-user')
  })
})

describe('Figma disconnect', () => {
  async function bound() {
    const { binding_id } = await persistFigmaBinding(
      TEAM,
      { ...draft, composioAccountId: 'ca_bound' },
      createBinderOnlyAccess(MEMBER),
    )

    s.deleted = []

    return (id = binding_id) => app().request(`/figma-integrations/${id}`, { method: 'DELETE' })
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
      await persistFigmaBinding(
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
