import assert from 'node:assert/strict'
import { test } from 'node:test'

import { expandAll } from './allSelection.ts'
import { EMPTY_CREDENTIAL_OPTIONS } from './constants.ts'
import {
  allCredentialAccess,
  defaultCredentialAccess,
  emptyCredentialAccess,
  pruneCredentialAccessToOptions,
} from './credentialAccess.ts'
import { buildMcpServerCredentialSections } from './credentialSectionsC.ts'
import {
  countSelectedCredentials,
  countTotalCredentials,
} from './credentialSelectorButtonCounts.ts'

test('All covers custom MCP servers in defaultCredentialAccess, allCredentialAccess and expandAll', () => {
  const options = {
    ...EMPTY_CREDENTIAL_OPTIONS,
    mcpServers: [{ id: '65f000000000000000000001', name: 'Homelab', url: 'https://1.1.1.1/mcp' }],
  }

  assert.deepEqual(defaultCredentialAccess(options).mcpServerIds, ['65f000000000000000000001'])
  assert.deepEqual(allCredentialAccess(options).mcpServerIds, ['65f000000000000000000001'])
  assert.deepEqual(
    expandAll({ ...emptyCredentialAccess(), allCredentials: true }, options).mcpServerIds,
    ['65f000000000000000000001'],
  )
  assert.equal(countTotalCredentials(options), 1)
  assert.equal(countSelectedCredentials(defaultCredentialAccess(options), options), 1)
  // A non-administrator is offered no MCP server, so All covers none.
  assert.deepEqual(allCredentialAccess(EMPTY_CREDENTIAL_OPTIONS).mcpServerIds, [])
})

test('pruneCredentialAccessToOptions keeps explicitly selected MCP servers and drops deleted ones', () => {
  const options = {
    ...EMPTY_CREDENTIAL_OPTIONS,
    mcpServers: [{ id: '65f000000000000000000001', name: 'Homelab', url: 'https://1.1.1.1/mcp' }],
  }
  const pruned = pruneCredentialAccessToOptions(
    {
      ...defaultCredentialAccess(options),
      mcpServerIds: ['65f000000000000000000001', '65f000000000000000000099'],
    },
    options,
  )

  assert.deepEqual(pruned.mcpServerIds, ['65f000000000000000000001'])
})

test('buildMcpServerCredentialSections renders admin URLs and handles empty or URL-less options', () => {
  assert.deepEqual(buildMcpServerCredentialSections([]), [])
  assert.deepEqual(
    buildMcpServerCredentialSections([
      { id: '65f000000000000000000001', name: 'Homelab', url: 'https://1.1.1.1/mcp' },
      { id: '65f000000000000000000002', name: 'NoUrl' },
    ]),
    [
      {
        id: 'mcp',
        provider: 'mcp',
        title: 'MCP servers',
        items: [
          {
            id: '65f000000000000000000001',
            label: 'Homelab',
            sublabel: 'https://1.1.1.1/mcp',
          },
          {
            id: '65f000000000000000000002',
            label: 'NoUrl',
            sublabel: '',
          },
        ],
      },
    ],
  )
})

test('All includes signed-in OAuth MCP servers and excludes unsigned or expired ones while prune keeps hand-picked ones', () => {
  const options = {
    ...EMPTY_CREDENTIAL_OPTIONS,
    mcpServers: [
      { id: '65f000000000000000000001', name: 'Static', url: 'https://static.example/mcp' },
      {
        id: '65f000000000000000000002',
        name: 'SignedIn',
        url: 'https://oauth1.example/mcp',
        authType: 'oauth' as const,
        oauthStatus: 'connected' as const,
      },
      {
        id: '65f000000000000000000003',
        name: 'NotSignedIn',
        url: 'https://oauth2.example/mcp',
        authType: 'oauth' as const,
        oauthStatus: 'not_signed_in' as const,
      },
      {
        id: '65f000000000000000000004',
        name: 'Expired',
        url: 'https://oauth3.example/mcp',
        authType: 'oauth' as const,
        oauthStatus: 'expired' as const,
      },
    ],
  }

  assert.deepEqual(defaultCredentialAccess(options).mcpServerIds, [
    '65f000000000000000000001',
    '65f000000000000000000002',
  ])
  assert.deepEqual(
    expandAll({ ...emptyCredentialAccess(), allCredentials: true }, options).mcpServerIds,
    ['65f000000000000000000001', '65f000000000000000000002'],
  )
  // Pruning keeps an explicitly selected unsigned/expired server so it is not lost on refresh.
  const pruned = pruneCredentialAccessToOptions(
    {
      ...emptyCredentialAccess(),
      mcpServerIds: ['65f000000000000000000003', '65f000000000000000000004'],
    },
    options,
  )

  assert.deepEqual(pruned.mcpServerIds, ['65f000000000000000000003', '65f000000000000000000004'])
  const [section] = buildMcpServerCredentialSections(options.mcpServers)

  assert.equal(section.items[1].sublabel, 'Connected · Only me · oauth1.example/mcp')
  assert.equal(section.items[2].sublabel, 'Not signed in · oauth2.example/mcp')
  assert.equal(section.items[3].sublabel, 'Sign-in expired · oauth3.example/mcp')
})
