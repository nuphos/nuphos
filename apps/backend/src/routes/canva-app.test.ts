import { describe, expect, test } from 'bun:test'

import { config } from '@/config'

import { installCanvaHarness, MEMBER, app, s, start } from './canva-app-testing'

installCanvaHarness()
describe('Canva managed OAuth start and callback', () => {
  test('only administrators can start a team connection', async () => {
    s.role = 'VIEWER'
    expect(
      (await app().request('/canva-integrations/start-oauth', { method: 'POST' })).status,
    ).toBe(403)
    expect(s.calls).toHaveLength(0)
  })
  test('falls back to a public NUPHOS_BACKEND_URL like the other connectors', async () => {
    config.agent.publicBackendUrl = undefined
    config.agent.backendUrl = 'https://api.example'
    const { state } = await start()

    expect(s.callbackUrls).toEqual([`https://api.example/canva-app/setup?state=${state}`])
  })
  test('refuses to start without a public HTTPS backend URL', async () => {
    config.agent.publicBackendUrl = undefined
    config.agent.backendUrl = 'http://nuphos-backend.prod.svc:3000'
    const response = await app().request('/canva-integrations/start-oauth', { method: 'POST' })

    expect(response.status).toBe(503)
    expect(s.calls).toHaveLength(0)
  })
  test('callback stages the original account and never trusts a callback account ID', async () => {
    const { state } = await start()
    const response = await app().request(
      `/canva-app/setup?state=${state}&status=success&connected_account_id=ca_attacker`,
    )

    expect(response.status).toBe(200)
    expect(s.staged).toHaveLength(1)
    expect(s.staged[0]).toMatchObject({
      provider: 'canva',
      requesterUserId: MEMBER,
      binding: { composioAccountId: 'ca_fixture' },
    })
    expect(s.writes).toBe(0)
    expect(s.deleted).toHaveLength(0)
    expect(s.calls.some((path) => path.includes('ca_attacker'))).toBe(false)
    await app().request(`/canva-app/setup?state=${state}&status=success`)
    expect(s.staged).toHaveLength(1)
  })
  test('expired, declined and unknown callbacks never stage a binding', async () => {
    const { state } = await start()

    s.pending[0]!.expiresAt = new Date(0)
    await app().request(`/canva-app/setup?state=${state}&status=success`)
    const second = await start()

    await app().request(`/canva-app/setup?state=${second.state}&status=failed`)
    await app().request('/canva-app/setup?state=unknown&status=success')
    expect(s.deleted).toEqual([
      '/api/v3.1/connected_accounts/ca_fixture',
      '/api/v3.1/connected_accounts/ca_fixture',
    ])
    expect(s.staged).toHaveLength(0)
    expect(s.writes).toBe(0)
  })
  test('the callback reads the profile with the profile tool only, in one session', async () => {
    const { state } = await start()

    await app().request(`/canva-app/setup?state=${state}&status=success`)
    expect(s.calls.filter((path) => path.includes('/tool_router/'))).toEqual([
      '/api/v3.1/tool_router/session',
      '/api/v3.1/tool_router/session/trs_fixture/execute',
    ])
    expect(s.staged[0]).toMatchObject({
      binding: { handle: 'Fixture' },
    })
  })
  test('a failed profile lookup deletes the pending connection without staging it', async () => {
    const { state } = await start()

    s.profileFails = true
    await app().request(`/canva-app/setup?state=${state}&status=success`)
    expect(s.staged).toHaveLength(0)
    expect(s.deleted).toEqual(['/api/v3.1/connected_accounts/ca_fixture'])
  })
  test('a cleanup failure is best effort and never forwards upstream secrets', async () => {
    const { state } = await start()

    s.cleanupFails = true
    const response = await app().request(`/canva-app/setup?state=${state}&status=failed`)

    expect(s.staged).toHaveLength(0)
    expect(s.deleted).toHaveLength(1)
    expect(await response.text()).not.toContain('fixture-secret-marker')
  })
})
