import { expect, test } from 'bun:test'

import { isAgentCredential } from '@/lib/identity/cli-token-access'

import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'

const callers: [string, CliTokenPrincipal | undefined, boolean][] = [
  // Such as a sign-in session.
  ['a request without a CLI token', undefined, false],
  ['a personal token', { id: 'p', kind: 'personal', name: 'Laptop' }, false],
  ['an agent token', { id: 'a', kind: 'agent', name: 'Deploy', teamId: 't1' }, true],
  [
    'a Bot’s token',
    { id: 'b', kind: 'agent', name: 'Bot', teamId: 't1', botSessionId: 's1' },
    true,
  ],
]

test.each(callers)('%s is recognised', (_who, cliToken, agent) => {
  expect(isAgentCredential(cliToken)).toBe(agent)
})
