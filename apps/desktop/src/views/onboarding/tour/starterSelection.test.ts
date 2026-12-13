import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LocalStarterUnavailable,
  localStarterDevice,
  pickLocalStarter,
  plannedLocalProvider,
  starterChoices,
  waitForLocalStarter,
  withTimeout,
} from './starterSelection.ts'

import type { LocalRuntimeState } from '../../../api/device-types.ts'
import type { RuntimeInstance } from '../../../types/runtime.ts'

const HERE = 'device-here'

function runtime(
  provider: string,
  local: Partial<NonNullable<RuntimeInstance['local']>> = {},
): RuntimeInstance {
  return {
    id: `${provider}@${local.deviceId ?? HERE}`,
    provider,
    label: provider,
    status: 'active',
    kind: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    local: { deviceId: HERE, online: true, signedIn: true, ...local },
  } as RuntimeInstance
}

const pick = (...runtimes: RuntimeInstance[]) => pickLocalStarter(runtimes, HERE)?.agentRuntime

test('Claude Code on this computer wins over Codex and Grok Build', () => {
  assert.equal(pick(runtime('grok'), runtime('codex'), runtime('claude-code')), 'claude-code')
})

test('only Codex, then only Grok Build, start the Bot here', () => {
  assert.equal(pick(runtime('codex'), runtime('opencode')), 'codex')
  assert.equal(pick(runtime('grok'), runtime('pi')), 'grok')
})

test('with none of them usable here, the Bot goes to the Box', () => {
  assert.equal(pick(), undefined)
  assert.equal(pick(runtime('opencode'), runtime('hermes')), undefined)
  assert.equal(pick(runtime('claude-code', { deviceId: 'box-1' })), undefined)
})

test('signed out, offline or failing its probe does not count as usable', () => {
  assert.equal(pick(runtime('claude-code', { signedIn: false }), runtime('codex')), 'codex')
  assert.equal(pick(runtime('claude-code', { online: false })), undefined)
  assert.equal(pick(runtime('codex', { probeError: 'not found' })), undefined)
})

test('a signed-in state the computer cannot tell still counts', () => {
  assert.equal(pick(runtime('claude-code', { signedIn: null })), 'claude-code')
})

test('withTimeout rejects a call that takes too long and passes a quick one', async () => {
  assert.equal(await withTimeout(Promise.resolve(1), 50), 1)
  await assert.rejects(
    withTimeout(new Promise((resolve) => setTimeout(resolve, 200)), 10),
    /Timed out/,
  )
})

const cli = (loggedIn: boolean | null) => ({ installed: true, path: '/bin/x', loggedIn }) as const

test('the planned runtime is the first starter installed and not signed out', () => {
  const statuses: Record<string, ReturnType<typeof cli> | { installed: false }> = {
    'claude-code': cli(false),
    codex: cli(true),
    grok: cli(null),
  }

  assert.equal(
    plannedLocalProvider((provider) => statuses[provider]),
    'codex',
  )
  statuses.codex = { installed: false }
  assert.equal(
    plannedLocalProvider((provider) => statuses[provider]),
    'grok',
  )
  assert.equal(
    plannedLocalProvider(() => ({ installed: false })),
    null,
  )
  assert.equal(
    plannedLocalProvider(() => null),
    null,
  )
})

test('the first Bot starts on this computer only with a device id, detection on and a starter', () => {
  const state = (claude: ReturnType<typeof cli> | null, patch: Partial<LocalRuntimeState> = {}) =>
    ({
      deviceId: HERE,
      agents: { 'claude-code': { cli: claude }, codex: { cli: null }, grok: { cli: null } },
      ...patch,
    }) as unknown as LocalRuntimeState

  assert.equal(localStarterDevice(state(cli(true))), HERE)
  assert.equal(localStarterDevice(state(cli(true), { deviceId: undefined })), undefined)
  assert.equal(localStarterDevice(state(cli(true), { detectionDisabled: true })), undefined)
  assert.equal(localStarterDevice(state(null)), undefined)
  assert.equal(localStarterDevice(null), undefined)
})

test('a starter that comes back online within the wait is used', async () => {
  let calls = 0
  const list = async () =>
    ++calls < 3 ? [runtime('claude-code', { online: false })] : [runtime('claude-code')]
  const got = await waitForLocalStarter(list, HERE, { waitMs: 1_000, pollMs: 5 })

  assert.deepEqual(got, { runtimeId: `claude-code@${HERE}`, agentRuntime: 'claude-code' })
  assert.equal(calls, 3)
})

test('a starter still unusable after the wait fails instead of falling back', async () => {
  let calls = 0
  const list = async () => {
    calls++
    if (calls === 2) throw new Error('network')

    return [runtime('codex', { online: false })]
  }

  await assert.rejects(
    waitForLocalStarter(list, HERE, { waitMs: 40, pollMs: 10 }),
    LocalStarterUnavailable,
  )
  assert.ok(calls >= 3)
})

test('waiting for the starter stops when cancelled', async () => {
  await assert.rejects(
    waitForLocalStarter(async () => [], HERE, { waitMs: 1_000, pollMs: 5, cancelled: () => true }),
    /Cancelled/,
  )
})

const signedIn = { installed: true, loggedIn: true }

test('the first Bot always has OpenCode to pick when there is a Box, even with nothing here', () => {
  assert.deepEqual(starterChoices(null, true), ['opencode'])
  assert.deepEqual(
    starterChoices({ deviceId: HERE, agents: {} } as unknown as LocalRuntimeState, true),
    ['opencode'],
  )
})

test('this computer’s usable runtimes come first, best first, then OpenCode', () => {
  const state = {
    deviceId: HERE,
    agents: {
      'claude-code': { cli: signedIn },
      codex: { cli: { installed: true, loggedIn: false } },
      grok: { cli: signedIn },
    },
  } as unknown as LocalRuntimeState

  assert.deepEqual(starterChoices(state, true), ['claude-code', 'grok', 'opencode'])
  assert.deepEqual(starterChoices(state, false), ['claude-code', 'grok'])
})

test('a picked runtime decides whether the Bot starts on this computer', () => {
  const state = {
    deviceId: HERE,
    agents: { 'claude-code': { cli: signedIn }, codex: { cli: signedIn } },
  } as unknown as LocalRuntimeState

  assert.equal(localStarterDevice(state, 'codex'), HERE)
  assert.equal(localStarterDevice(state, 'opencode'), undefined)
  assert.equal(localStarterDevice(state, 'grok'), undefined)
})

test('a pick is never swapped for a better runtime that is also usable', () => {
  const both = [runtime('claude-code'), runtime('codex')]

  assert.equal(pickLocalStarter(both, HERE, 'codex')?.agentRuntime, 'codex')
  assert.equal(pickLocalStarter(both, HERE)?.agentRuntime, 'claude-code')
  assert.equal(pickLocalStarter([runtime('claude-code')], HERE, 'codex'), null)
})
