import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

test('starting team OAuth forwards its arguments through IPC', async () => {
  const calls: unknown[][] = []

  mock.module('electron', {
    namedExports: {
      ipcRenderer: {
        invoke: async (...args: unknown[]) => {
          calls.push(args)
        },
      },
    },
  })

  const { teamOAuthApi } = await import('./api-team-oauth.ts')

  await teamOAuthApi.atlasStartLinearOAuth('team-a')
  await teamOAuthApi.atlasStartGithubInstall('team-a')
  await teamOAuthApi.atlasStartCloudflareConnect('team-a', ['dns.read'])

  assert.deepEqual(calls, [
    ['atlas:startLinearOAuth', 'team-a'],
    ['atlas:startGithubInstall', 'team-a'],
    ['atlas:startCloudflareConnect', 'team-a', ['dns.read']],
  ])
})
