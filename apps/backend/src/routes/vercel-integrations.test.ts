import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { createBinderOnlyAccess } from '@/lib/byos/access'

import { installVercelHarness, MEMBER, TEAM, app, s, start } from './vercel-app-testing'
import { persistVercelBinding, publicView } from './vercel-integrations'

installVercelHarness()
const draft = {
  handle: 'Fixture',
  email: null,
  authorizedBy: MEMBER,
  installationId: 'icfg_fixture',
}
const cancel = (state: string) =>
  app().request(`/vercel-integrations/start-oauth/${state}`, { method: 'DELETE' })

describe('Vercel authorization cancel', () => {
  test('cancel removes the pending connection and prevents late approval', async () => {
    const { state } = await start()

    expect((await cancel(state)).status).toBe(204)
    await app().request(`/vercel-app/setup?state=${state}&code=install-code`)
    expect(s.staged).toHaveLength(0)
  })
  test('cancel after the browser step discards the staged grant', async () => {
    const { state } = await start()

    await app().request(`/vercel-app/setup?state=${state}&code=install-code`)
    expect(s.staged).toHaveLength(1)
    expect((await cancel(state)).status).toBe(204)
    expect(s.staged).toHaveLength(0)
  })
  test('cancel leaves a staged grant of another provider alone', async () => {
    s.staged.push({ _id: 'other-state', provider: 'trello', binding: {} })
    expect((await cancel('other-state')).status).toBe(204)
    expect(s.staged).toHaveLength(1)
  })
})

describe('Vercel bindings', () => {
  test('a second grant by the same Vercel user keeps the first connection', async () => {
    const first = await persistVercelBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))
    const second = await persistVercelBinding(
      TEAM,
      { ...draft, installationId: 'icfg_other_scope' },
      createBinderOnlyAccess(MEMBER),
    )

    expect(second.binding_id).not.toBe(first.binding_id)
    expect(s.stored.map((binding) => binding.installationId)).toEqual([
      'icfg_fixture',
      'icfg_other_scope',
    ])
    expect(second.account_name).toMatch(/^Fixture · \d{4}-\d{2}-\d{2}$/u)
  })

  test('the list hides a connection allow-listed only to another member', async () => {
    await persistVercelBinding(TEAM, draft, createBinderOnlyAccess(new ObjectId().toHexString()))
    const own = await persistVercelBinding(
      TEAM,
      { ...draft, installationId: 'icfg_own' },
      createBinderOnlyAccess(MEMBER),
    )
    const body = (await (await app().request('/vercel-integrations')).json()) as {
      integrations: { id: string }[]
    }

    expect(body.integrations).toHaveLength(1)
    expect(body.integrations[0]?.id).toBe(own.binding_id)
  })

  test('public metadata does not expose the installation or credentials', () => {
    const view = publicView({
      id: new ObjectId(),
      label: 'Fixture',
      handle: 'fixture',
      email: null,
      authorizedBy: MEMBER,
      createdAt: new Date(),
      installationId: 'icfg_private',
    })

    expect(JSON.stringify(view)).not.toContain('icfg_private')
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

    await app().request(`/vercel-app/setup?state=${state}&code=install-code`)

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
    const { binding_id } = await persistVercelBinding(TEAM, draft, createBinderOnlyAccess(MEMBER))

    return (id = binding_id) => app().request(`/vercel-integrations/${id}`, { method: 'DELETE' })
  }

  test('removes the binding', async () => {
    const disconnect = await bound()

    expect((await disconnect()).status).toBe(204)
    expect(s.stored).toHaveLength(0)
  })
  test('a disconnect that loses to an access change keeps the binding', async () => {
    const disconnect = await bound()

    s.accessChanged = true
    expect((await disconnect()).status).toBe(409)
    expect(s.stored).toHaveLength(1)
  })
})
