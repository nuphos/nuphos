import { describe, expect, test } from 'bun:test'

import { config } from '@/config'

import { installVercelHarness, MEMBER, app, s, start } from './vercel-app-testing'

installVercelHarness()
describe('Vercel install start and callback', () => {
  test('only administrators can start a team connection', async () => {
    s.role = 'VIEWER'
    expect(
      (await app().request('/vercel-integrations/start-oauth', { method: 'POST' })).status,
    ).toBe(403)
    expect(s.calls).toHaveLength(0)
  })
  test('sends the member to the integration install page with the state', async () => {
    const response = await app().request('/vercel-integrations/start-oauth', { method: 'POST' })
    const { state, authorizeUrl } = (await response.json()) as {
      state: string
      authorizeUrl: string
    }

    expect(authorizeUrl).toBe(`https://vercel.com/integrations/nuphos-fixture/new?state=${state}`)
    expect(s.calls).toHaveLength(0)
  })
  test('refuses to start while the integration is not configured', async () => {
    config.byos.vercel.integrationSlug = undefined
    const response = await app().request('/vercel-integrations/start-oauth', { method: 'POST' })

    expect(response.status).toBe(503)
    expect(s.pending).toHaveLength(0)
  })
  test('callback exchanges the code and stages the installation', async () => {
    const { state } = await start()
    const response = await app().request(`/vercel-app/setup?state=${state}&code=install-code`)

    expect(response.status).toBe(200)
    expect(s.staged).toHaveLength(1)
    expect(s.staged[0]).toMatchObject({
      provider: 'vercel',
      requesterUserId: MEMBER,
      binding: { installationId: 'icfg_fixture', handle: 'Fixture' },
    })
    expect(s.writes).toBe(0)
    expect(s.calls).toContain('/v2/user')
    await app().request(`/vercel-app/setup?state=${state}&code=install-code`)
    expect(s.staged).toHaveLength(1)
  })
  test('expired, declined and unknown callbacks never stage a binding', async () => {
    const { state } = await start()

    s.pending[0]!.expiresAt = new Date(0)
    await app().request(`/vercel-app/setup?state=${state}&code=install-code`)
    const second = await start()

    await app().request(`/vercel-app/setup?state=${second.state}`)
    await app().request('/vercel-app/setup?state=unknown&code=install-code')
    expect(s.staged).toHaveLength(0)
    expect(s.calls).toHaveLength(0)
    expect(s.writes).toBe(0)
  })
  test('a rejected code or a failed profile lookup stages nothing', async () => {
    s.codeRejected = true
    await app().request(`/vercel-app/setup?state=${(await start()).state}&code=used-code`)
    s.codeRejected = false
    s.profileFails = true
    await app().request(`/vercel-app/setup?state=${(await start()).state}&code=install-code`)
    expect(s.staged).toHaveLength(0)
  })
})
