import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

import { test } from 'bun:test'

import { installedRuntimes, runtimeStatuses, STATUS_TEXT } from './runtimeStatuses'

import type { LocalRuntimeState } from '../../../api'
import type { LocalAgentStatus } from '../setup/agentSetup'

// The runtime's state, under its name on the Runtimes page.
const ENGLISH: Record<LocalAgentStatus, string> = {
  ready: 'Signed in and ready to use',
  checking: 'Checking installation and sign-in…',
  'signed-out': 'Sign in to use your subscription',
  unknown: 'Could not tell if it is signed in',
  missing: 'Install this runtime to get started',
  found: 'Installed. Development builds don’t check sign-in.',
  unavailable: 'Local runtime detection is unavailable',
}

const cli = (loggedIn: boolean) => ({ installed: true, path: '/usr/local/bin/agent', loggedIn })

function state(overrides: Partial<LocalRuntimeState> = {}): LocalRuntimeState {
  return {
    agents: {
      'claude-code': { available: true, online: true, cli: cli(true) },
      codex: { available: true, online: false, cli: cli(false) },
      grok: { available: true, online: false, cli: { installed: false } },
    },
    workspace: null,
    userId: 'richard-hendricks',
    ...overrides,
  } as unknown as LocalRuntimeState
}

test('every runtime state has its own label', () => {
  for (const [status, text] of Object.entries(ENGLISH))
    assert.equal(STATUS_TEXT[status as LocalAgentStatus](), text)
  assert.deepEqual(Object.keys(STATUS_TEXT).sort(), Object.keys(ENGLISH).sort())
})

test('every label is translated in every locale', () => {
  const dir = new URL('../../../i18n/locales/', import.meta.url)

  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const messages = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as Record<string, string>

    for (const text of Object.values(ENGLISH))
      assert.ok(messages[text]?.trim(), `${file} translates "${text}"`)
  }
})

test('each runtime gets its state from this computer, nothing seen yet reads as checking', () => {
  const statuses = runtimeStatuses(state(), null)

  assert.equal(statuses['claude-code'], 'ready')
  assert.equal(statuses.codex, 'signed-out')
  assert.equal(statuses.grok, 'missing')
  assert.equal(statuses.opencode, 'checking')
  assert.equal(runtimeStatuses(null, null).codex, 'checking')
})

test('with local runtimes off, a scan tells installed from missing', () => {
  const off = state({ detectionDisabled: true })

  assert.equal(runtimeStatuses(off, ['codex']).codex, 'found')
  assert.equal(runtimeStatuses(off, ['codex'])['claude-code'], 'missing')
  assert.equal(runtimeStatuses(off, null).codex, 'unavailable')
})

test('only ready, signed-out and found runtimes count as installed, in Nuphos order', () => {
  const statuses = {
    ...runtimeStatuses(null, null),
    opencode: 'found',
    codex: 'signed-out',
    'claude-code': 'ready',
    grok: 'missing',
    hermes: 'unavailable',
  } as const

  assert.deepEqual(installedRuntimes(statuses), ['claude-code', 'codex', 'opencode'])
})
