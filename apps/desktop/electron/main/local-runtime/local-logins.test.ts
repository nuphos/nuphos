import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

mock.module('../../agent/http.ts', { namedExports: { callJson: () => assert.fail() } })
mock.module('../device-identity.ts', { namedExports: { readDeviceIdentity: () => assert.fail() } })
mock.module('./agent-cli.ts', { namedExports: { findAgentCli: () => null } })
mock.module('./agent-home.ts', { namedExports: { prepareAgentHome: () => assert.fail() } })

const { localLogins } = await import('./local-logins.ts')

test('a missing Claude CLI refreshes the stale sign-in row without restarting the runtime', async () => {
  const checks: string[] = []
  const logins = localLogins({
    changed: () => assert.fail(),
    refresh: async (provider, restart) => {
      checks.push(`${provider}:${restart}`)
      throw new Error('probe failed')
    },
    adopt: async () => assert.fail(),
    userId: () => 'user',
    userEnv: async () => ({}),
    userDir: () => '/unused',
    ownerHome: () => '/unused',
    bundleRoot: () => '/unused',
  })

  await assert.rejects(logins.start('claude-code'), /Install the runtime/)
  assert.deepEqual(checks, ['claude-code:false'])
  assert.equal(logins.state('claude-code').state, 'idle')
})
