import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  draftOf,
  inputOf,
  parseScopes,
  serverNameProblem,
  updateDraftUrl,
} from './mcpServerEditorDraft.ts'

import type { TeamMcpServer } from '../../types/mcp-servers.ts'

const existingServer: TeamMcpServer = {
  id: '65f0000000000000000001',
  name: 'homelab',
  url: 'https://mcp.example.com/mcp',
  authType: 'headers',
  headers: ['Authorization', 'X-Tenant'],
  createdAt: '2026-11-24T00:00:00.000Z',
  updatedAt: '2026-11-24T00:00:00.000Z',
}

const existingOAuthServer: TeamMcpServer = {
  id: '65f0000000000000000002',
  name: 'linear-mcp',
  url: 'https://mcp.linear.example/mcp',
  authType: 'oauth',
  headers: [],
  oauthStatus: 'connected',
  oauth: {
    clientId: 'client-123',
    hasClientSecret: true,
    scopes: ['read', 'write'],
  },
  createdAt: '2026-11-24T00:00:00.000Z',
  updatedAt: '2026-11-24T00:00:00.000Z',
}

test('inputOf keeps saved headers when left blank and replaces them when a new value is entered', () => {
  const draft = draftOf(existingServer)

  draft.headers[1] = { ...draft.headers[1], value: 'new-tenant' }
  draft.headers.push({ name: 'X-Extra', value: 'extra-value', saved: false })

  assert.deepEqual(inputOf(draft, existingServer.url), {
    name: 'homelab',
    url: 'https://mcp.example.com/mcp',
    authType: 'headers',
    headers: [
      { name: 'Authorization' },
      { name: 'X-Tenant', value: 'new-tenant' },
      { name: 'X-Extra', value: 'extra-value' },
    ],
  })
})

test('inputOf sends empty value when a saved header is renamed (saved becomes false)', () => {
  const draft = draftOf(existingServer)

  draft.headers[0] = { name: 'X-Api-Key', value: 'secret-123', saved: false }

  assert.deepEqual(inputOf(draft, existingServer.url), {
    name: 'homelab',
    url: 'https://mcp.example.com/mcp',
    authType: 'headers',
    headers: [{ name: 'X-Api-Key', value: 'secret-123' }, { name: 'X-Tenant' }],
  })
})

test('updateDraftUrl clears saved headers when URL changes while keeping unsaved headers', () => {
  const draft = draftOf(existingServer)

  draft.headers.push({ name: 'X-New', value: 'fresh', saved: false })

  const unchanged = updateDraftUrl(draft, existingServer.url, existingServer.url)

  assert.equal(unchanged.headers.length, 3)

  const changed = updateDraftUrl(draft, 'https://other.example.com/mcp', existingServer.url)

  assert.equal(changed.url, 'https://other.example.com/mcp')
  assert.deepEqual(changed.headers, [{ name: 'X-New', value: 'fresh', saved: false }])
  assert.deepEqual(inputOf(changed, existingServer.url), {
    name: 'homelab',
    url: 'https://other.example.com/mcp',
    authType: 'headers',
    headers: [{ name: 'X-New', value: 'fresh' }],
  })
})

test('inputOf drops blank saved headers if URL differs from originalUrl even without updateDraftUrl', () => {
  const draft = {
    ...draftOf(existingServer),
    url: 'https://attacker.example.com/mcp',
  }

  draft.headers[1] = { ...draft.headers[1], value: 're-entered' }

  assert.deepEqual(inputOf(draft, existingServer.url), {
    name: 'homelab',
    url: 'https://attacker.example.com/mcp',
    authType: 'headers',
    headers: [{ name: 'X-Tenant', value: 're-entered' }],
  })
})

test('draftOf and inputOf handle browser sign-in (OAuth) servers and secret retention', () => {
  const draft = draftOf(existingOAuthServer)

  assert.equal(draft.authType, 'oauth')
  assert.equal(draft.clientId, 'client-123')
  assert.equal(draft.hasClientSecret, true)
  assert.equal(draft.scopes, 'read write')

  // Blank clientSecret omits the field when hasClientSecret is true so backend keeps it.
  assert.deepEqual(inputOf(draft, existingOAuthServer.url), {
    name: 'linear-mcp',
    url: 'https://mcp.linear.example/mcp',
    authType: 'oauth',
    headers: [],
    oauth: {
      clientId: 'client-123',
      scopes: ['read', 'write'],
    },
  })

  // Changing URL clears hasClientSecret so the stored secret is never kept for a new host.
  const moved = updateDraftUrl(draft, 'https://mcp.other.example/mcp', existingOAuthServer.url)

  assert.equal(moved.hasClientSecret, false)
  assert.deepEqual(inputOf(moved, existingOAuthServer.url), {
    name: 'linear-mcp',
    url: 'https://mcp.other.example/mcp',
    authType: 'oauth',
    headers: [],
    oauth: {
      clientId: 'client-123',
      clientSecret: null,
      scopes: ['read', 'write'],
    },
  })
})

test('parseScopes splits whitespace and commas cleanly', () => {
  assert.deepEqual(parseScopes(' read, write  admin '), ['read', 'write', 'admin'])
  assert.deepEqual(parseScopes('   '), [])
})

test('serverNameProblem agrees with the backend name rule', () => {
  for (const name of ['a', 'Homelab_MCP-2', ' padded ', 'nuphos-toolbox', 'a'.repeat(64)]) {
    assert.equal(serverNameProblem(name), null, name)
  }
  for (const name of ['MCP Portal', '-lead', '_lead', 'dots.no', '中文', 'a'.repeat(65)]) {
    assert.equal(serverNameProblem(name), 'invalid', name)
  }
  for (const name of [
    'nuphos-tools',
    'NUPHOS-Credentials',
    'nuphos-tools_2',
    'nuphos-desktop',
    'nuphos',
    'NuphosTools',
  ]) {
    assert.equal(serverNameProblem(name), 'reserved', name)
  }
  // A server that already has such a name is saved with it, not with another one.
  assert.equal(serverNameProblem('nuphos', 'nuphos'), null)
  assert.equal(serverNameProblem('nuphos-tools_x', 'nuphos-tools_x'), null)
  assert.equal(serverNameProblem('nuphos_tools', 'nuphos'), 'reserved')
  // The form mirrors these two expressions; a backend change must change both.
  const backend = readFileSync(
    new URL('../../../../backend/src/lib/mcp/team-servers.ts', import.meta.url),
    'utf8',
  )

  assert.ok(backend.includes('/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/'))
  assert.ok(backend.includes('/^nuphos([-_]*(credentials|tools|desktop)([-_].*)?)?$/i'))
})
