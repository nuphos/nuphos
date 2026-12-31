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
    version: '0.120.0',
    error:
      'Codex 0.120.0 is too old to run here. Update Codex to 0.155.0 or newer, then try again.',
  }
  const agents = agentsWith({
    codex: { cli: outdated },
    dsh: {
      cli: {
        installed: false,
        error: "DeepSeek Harness couldn't start on this computer (dsh --version failed).",
      },
    },
  })

  const status = tunnelStatusOf(agents, 'https://api.test')

  assert.deepEqual(status.agents['codex'], {
    cli: { installed: false, loggedIn: false, probeError: outdated.error },
    version: 'codex 0.120.0',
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
    version: '0.120.0',
    error:
      'Codex 0.120.0 is too old to run here. Update Codex to 0.155.0 or newer, then try again.',
  }
  const agents = agentsWith({ codex: { cli: outdated } })
  const entry = {
    metadata: {
      instanceId: '11111111-1111-4111-8111-111111111111',
      provider: 'codex' as const,
      label: 'Team Codex',
      state: 'ready' as const,
    },
    controller: {
      state: () => ({
        agents: { codex: { available: true, adopted: true, online: false, cli: outdated } },
        workspace: null,
        userId: 'u1',
      }),
      status: () => tunnelStatusOf(agents, 'https://api.test', (p) => p === 'codex'),
    },
  } as unknown as Entry

  assert.deepEqual(instanceStatus([entry]), [
    {
      instanceId: '11111111-1111-4111-8111-111111111111',
      provider: 'codex',
      label: 'Team Codex',
      state: 'ready',
      version: 'codex 0.120.0',
      cli: { installed: false, loggedIn: false, probeError: outdated.error },
    },
  ])
})

test('tunnelStatusOf says why an agent is absent', () => {
  const agents = agentsWith({
    codex: { cli: { installed: true, path: '/bin/codex', loggedIn: true }, error: 'It failed.' },
  })
  const status = tunnelStatusOf(agents, 'https://api.test')

  assert.equal(status.agents['codex'], undefined)
  assert.deepEqual(status.agentErrors, { codex: 'It failed.' })
})

test('a custom provider is reported by its host for this computer’s own and an added agent', () => {
  const cli: AgentCliStatus = {
    installed: true,
    path: '/usr/bin/codex',
    loggedIn: true,
    customProvider: 'gw.example.com',
  }
  const agents = agentsWith({ codex: { cli, runtime: {} as Agent['runtime'] } })
  const added = {
    metadata: { instanceId: 'i-1', provider: 'codex', label: 'Codex' },
    controller: {
      state: () => ({ agents }),
      status: () => tunnelStatusOf(agents, 'https://api.test'),
    },
  } as unknown as Entry

  assert.equal(
    tunnelStatusOf(agents, 'https://api.test').agents.codex?.cli.customProvider,
    'gw.example.com',
  )
  assert.equal(instanceStatus([added])[0]?.cli?.customProvider, 'gw.example.com')
})
