import { expect, test } from 'bun:test'

import { useRuntimeRegistry } from '@/lib/test/doubles/runtime-registry'

import { withRuntimeReadiness } from './runtime-catalog'

import type { RuntimeInstance } from './runtime-instances'

const ready = ['claude-code', 'grok', 'antigravity'].map((provider) => ({
  provider,
  runtimeId: `ready-${provider}`,
  url: 'wss://ready/acp',
  authKey: 'k',
}))

useRuntimeRegistry({
  resolveTeamRuntimeEndpoints: async (
    _teamId: string,
    provider = 'claude-code',
    purpose = 'transport',
  ) =>
    [
      ...ready,
      // Holds a chat key but no control key: it chats, but its usage cannot be read.
      ...(purpose === 'transport'
        ? [
            {
              provider: 'claude-code',
              runtimeId: 'chat-key-only',
              url: 'wss://ready/acp',
              authKey: 'k',
            },
          ]
        : []),
    ].filter((endpoint) => provider === 'all' || endpoint.provider === provider),
})

const agent = (
  id: string,
  kind: RuntimeInstance['kind'],
  status: RuntimeInstance['status'] = 'active',
  provider: RuntimeInstance['provider'] = 'claude-code',
) => ({ id, kind, status, provider, label: id, createdAt: '' }) as RuntimeInstance

test('only an enabled registered agent without a reachable endpoint is flagged', async () => {
  const flagged = await withRuntimeReadiness('team', [
    agent('ready-claude-code', 'external'),
    // Each provider's agents are looked up among that provider's endpoints.
    agent('ready-grok', 'external', 'active', 'grok'),
    agent('ready-antigravity', 'external', 'active', 'antigravity'),
    agent('starting', 'external'),
    agent('elsewhere', 'external'),
    agent('off', 'external', 'disabled'),
    agent('local:me', 'local'),
  ])

  expect(flagged.filter((instance) => instance.notReady).map((instance) => instance.id)).toEqual([
    'starting',
    'elsewhere',
  ])
})

test('an agent with a chat key but no control key stays selectable', async () => {
  const [chatOnly] = await withRuntimeReadiness('team', [agent('chat-key-only', 'external')])

  expect(chatOnly?.notReady).toBeUndefined()
})
