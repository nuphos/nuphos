import assert from 'node:assert/strict'
import { test } from 'node:test'

import { localAgentStatus, readyLocalAgents, setupAgentStatus } from './agentSetup.ts'

import type { LocalRuntimeState } from '../../../api/device-types.ts'

const installed = (loggedIn: boolean | null) =>
  ({ installed: true, path: '/usr/local/bin/agent', loggedIn }) as const

test('a local agent is ready only when its CLI is installed and signed in', () => {
  assert.equal(localAgentStatus(null), 'checking')
  assert.equal(localAgentStatus(undefined), 'checking')
  assert.equal(localAgentStatus({ installed: false }), 'missing')
  assert.equal(localAgentStatus(installed(false)), 'signed-out')
  assert.equal(localAgentStatus(installed(null)), 'unknown')
  assert.equal(localAgentStatus(installed(true)), 'ready')
})

test('ready local agents keep the Claude Code, Codex order', () => {
  const state = {
    agents: {
      'claude-code': { available: true, online: false, cli: installed(true) },
      codex: { available: true, online: true, cli: installed(true) },
    },
    workspace: null,
    userId: 'u1',
  } satisfies LocalRuntimeState

  assert.deepEqual(readyLocalAgents(state), ['claude-code', 'codex'])
  assert.deepEqual(
    readyLocalAgents({
      ...state,
      agents: { ...state.agents, codex: { ...state.agents.codex, cli: { installed: false } } },
    }),
    ['claude-code'],
  )
  assert.deepEqual(readyLocalAgents(null), [])
})

test('disabled dev detection and runtime failures never stay checking', () => {
  const state = {
    detectionDisabled: true,
    agents: { codex: { cli: null } },
  } as unknown as LocalRuntimeState

  assert.equal(setupAgentStatus(state, 'codex'), 'unavailable')
  assert.equal(setupAgentStatus(null, 'codex'), 'checking')
  assert.equal(setupAgentStatus({ ...state, detectionDisabled: false }, 'codex'), 'checking')
  assert.equal(
    setupAgentStatus(
      {
        ...state,
        detectionDisabled: false,
        agents: {
          ...state.agents,
          codex: { available: false, online: false, cli: null, error: 'Missing bundle' },
        },
      },
      'codex',
    ),
    'unavailable',
  )
})

test('a check with no answer is unknown, except where signing in from the row settles it', () => {
  const state = {
    agents: { antigravity: { cli: installed(null) }, codex: { cli: installed(null) } },
  } as unknown as LocalRuntimeState

  assert.equal(setupAgentStatus(state, 'antigravity'), 'unknown')
  assert.equal(setupAgentStatus(state, 'codex'), 'signed-out')
})
