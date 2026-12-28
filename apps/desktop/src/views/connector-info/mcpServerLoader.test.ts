import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import { queryClient } from '../../lib/query/client.ts'

import { loadMcpServerInfo } from './mcpServerLoader.ts'

const URL_TO_ALLOW = 'https://api.example.com/personal-credentials/custom-mcp/callback'
const server = {
  id: 'server-1',
  name: 'Homelab',
  url: 'https://mcp.example.com/mcp',
  authType: 'oauth',
  headers: [],
  createdAt: '2026-01-01T00:00:00.000Z',
}

async function redirectRow(callback: () => Promise<string | null>) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      api: {
        atlasListMcpServers: () => Promise.resolve([server]),
        atlasGetMcpOAuthCallback: callback,
      },
    },
  })
  const info = await loadMcpServerInfo('team-1', 'server-1')

  assert.ok(info)

  return info.fields.find((field) => field.label === 'Redirect URL')
}

beforeEach(() => queryClient.clear())

test('the connection details of a browser sign-in server offer its redirect URL to copy', async () => {
  assert.deepEqual(await redirectRow(() => Promise.resolve(URL_TO_ALLOW)), {
    label: 'Redirect URL',
    value: URL_TO_ALLOW,
    copy: true,
  })
})

test('the details still load from a backend that has no redirect URL to give', async () => {
  assert.equal(await redirectRow(() => Promise.reject(new Error('route_not_found'))), undefined)
})
