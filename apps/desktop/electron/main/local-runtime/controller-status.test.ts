import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { tunnelStatusOf } from './controller-status.ts'
import { freshAgent } from './controller-types.ts'
import { instanceStatus } from './instance-entries.ts'

import type { AgentCliStatus, LocalAgentProvider } from './agent-cli.ts'
import type { Agent } from './controller-types.ts'
import type { Entry } from './instance-entries.ts'

function agentsWith(overrides: Partial<Record<LocalAgentProvider, Partial<Agent>>>) {
  return Object.fromEntries(
    LOCAL_AGENT_PROVIDERS.map((provider) => [
      provider,
      { ...freshAgent(), ...overrides[provider] },
    ]),
  ) as Record<LocalAgentProvider, Agent>
}

test('tunnelStatusOf preserves version when a CLI fails the minimum-version probe', () => {
  const outdated: AgentCliStatus = {
    installed: false,
    version: '2.1.310',
    error:
      'Claude Code 2.1.310 is too old to run here. Update Claude Code to 2.1.326 or newer, then try again.',
  }
  const agents = agentsWith({
    'claude-code': { cli: outdated },
    dsh: {
      cli: {
        installed: false,
        error: "DeepSeek Harness couldn't start on this computer (dsh --version failed).",
      },
    },
  })

  const status = tunnelStatusOf(agents, 'https://api.test')

  assert.deepEqual(status.agents['claude-code'], {
    cli: { installed: false, loggedIn: false, probeError: outdated.error },
    version: 'claude-code 2.1.310',
  })
  assert.deepEqual(status.agents.dsh, {
    cli: {
      installed: false,
      loggedIn: false,
      probeError: "DeepSeek Harness couldn't start on this computer (dsh --version failed).",
    },
  })
})

test('instanceStatus preserves version on added instances whose CLI failed the minimum-version probe', () => {
  const outdated: AgentCliStatus = {
    installed: false,
    version: '2.1.310',
    error:
      'Claude Code 2.1.310 is too old to run here. Update Claude Code to 2.1.326 or newer, then try again.',
  }
  const agents = agentsWith({ 'claude-code': { cli: outdated } })
  const entry = {
    metadata: {
      instanceId: '11111111-1111-4111-8111-111111111111',
      provider: 'claude-code' as const,
      label: 'Team Claude',
      state: 'ready' as const,
    },
    controller: {
      state: () => ({
        agents: { 'claude-code': { available: true, adopted: true, online: false, cli: outdated } },
        workspace: null,
        userId: 'u1',
      }),
      status: () => tunnelStatusOf(agents, 'https://api.test', (p) => p === 'claude-code'),
    },
  } as unknown as Entry

  assert.deepEqual(instanceStatus([entry]), [
    {
      instanceId: '11111111-1111-4111-8111-111111111111',
      provider: 'claude-code',
      label: 'Team Claude',
      state: 'ready',
      version: 'claude-code 2.1.310',
      cli: { installed: false, loggedIn: false, probeError: outdated.error },
    },
  ])
})
