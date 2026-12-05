import assert from 'node:assert/strict'

import { afterEach, beforeEach, mock, test } from 'bun:test'

import type { AgentDevice } from '../../../api/device-types'
import type { RuntimeInstance } from '../../../types/runtime'

const TEAM = 'team-pied-piper'
const SECOND = 1_000

let boxes: () => AgentDevice[] = () => []
let runtimes: () => RuntimeInstance[] = () => []
let failList: () => boolean = () => false
let boxAvailable = true
let polls = 0

mock.module('../../../api', () => ({
  api: {
    boxListDevices: async ({ teamId }: { teamId: string }) => {
      assert.equal(teamId, TEAM)
      polls += 1
      // A wait with no cap would spin forever on the fake clock; fail it instead.
      if (now > 3_600 * SECOND) throw new Error('still waiting after an hour')
      if (failList()) throw new Error('backend unreachable')

      return { devices: boxes(), boxAvailable }
    },
    atlasListRuntimeInstances: async () => runtimes(),
    // No signed-in Claude Code, Codex or Grok Build on this computer.
    localRuntimeGetState: async () => null,
  },
}))

const { ClaimFailure, starterRuntime, waitForOpenCode } = await import('./claimComputer')

// A clock that each poll's sleep moves on, so minutes of waiting take no time.
let now = 0
const realNow = Date.now
const realSetTimeout = globalThis.setTimeout

beforeEach(() => {
  now = 0
  polls = 0
  failList = () => false
  boxAvailable = true
  Date.now = () => now
  globalThis.setTimeout = ((resolve: () => void, ms = 0) => {
    now += ms
    queueMicrotask(resolve)

    return 0
  }) as unknown as typeof setTimeout
})

afterEach(() => {
  Date.now = realNow
  globalThis.setTimeout = realSetTimeout
})

function box(deviceId: string, label: string, state: string): AgentDevice {
  return { deviceId, label, box: { state } } as unknown as AgentDevice
}

function openCode(deviceId: string): RuntimeInstance {
  return {
    id: `opencode@${deviceId}`,
    provider: 'opencode',
    status: 'active',
    local: { deviceId, online: true, signedIn: true },
  } as unknown as RuntimeInstance
}

const never = () => false

test('no Box after three minutes fails instead of waiting forever', async () => {
  boxes = () => []

  await assert.rejects(waitForOpenCode(TEAM, never), ClaimFailure)
  assert.ok(now >= 180 * SECOND && now < 190 * SECOND, `failed at ${now / SECOND}s`)
})

test('a Box still starting after five minutes fails whatever state it is in', async () => {
  boxes = () => [box('box-1', 'Computer 1', 'starting')]
  runtimes = () => []

  await assert.rejects(waitForOpenCode(TEAM, never), ClaimFailure)
  assert.ok(now >= 300 * SECOND && now < 310 * SECOND, `failed at ${now / SECOND}s`)
})

test('the free computer reporting an error fails at once', async () => {
  boxes = () => [box('box-1', 'Computer 1', 'error')]
  runtimes = () => [openCode('box-1')]

  await assert.rejects(waitForOpenCode(TEAM, never), ClaimFailure)
  assert.equal(polls, 1)
})

test('every Box in error fails at once when none is the free computer', async () => {
  boxes = () => [box('box-2', 'Gilfoyle’s rig', 'error')]
  runtimes = () => [openCode('box-2')]

  await assert.rejects(waitForOpenCode(TEAM, never), ClaimFailure)
  assert.equal(polls, 1)
})

test('OpenCode on the free computer is taken once it is usable, not another Box’s', async () => {
  boxes = () => [box('box-2', 'Dinesh’s Box', 'running'), box('box-1', 'Computer 1', 'running')]
  runtimes = () =>
    now >= 30 * SECOND ? [openCode('box-2'), openCode('box-1')] : [openCode('box-2')]

  assert.equal(await waitForOpenCode(TEAM, never), 'opencode@box-1')
  assert.ok(now >= 30 * SECOND && now < 40 * SECOND)
})

test('a failing backend is retried until the no-Box limit, then its error is thrown', async () => {
  failList = () => now < 60 * SECOND
  boxes = () => [box('box-1', 'Computer 1', 'running')]
  runtimes = () => [openCode('box-1')]

  assert.equal(await waitForOpenCode(TEAM, never), 'opencode@box-1', 'early errors are retried')

  now = 0
  failList = () => true
  await assert.rejects(waitForOpenCode(TEAM, never), /backend unreachable/)
  assert.ok(now >= 180 * SECOND && now < 190 * SECOND, `failed at ${now / SECOND}s`)
})

test('leaving the page stops the wait', async () => {
  boxes = () => [box('box-1', 'Computer 1', 'starting')]
  runtimes = () => []

  await assert.rejects(
    waitForOpenCode(TEAM, () => now >= 9 * SECOND),
    (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
  )
  assert.ok(now < 300 * SECOND)
})

test('with nothing on this computer, the first Bot waits for OpenCode on the free computer', async () => {
  boxes = () => [box('box-1', 'Computer 1', 'running')]
  runtimes = () => [openCode('box-1')]

  assert.deepEqual(await starterRuntime(TEAM, never), {
    runtimeId: 'opencode@box-1',
    agentRuntime: 'opencode',
  })
})

test('a backend without Boxes has no free computer to wait for', async () => {
  boxAvailable = false
  boxes = () => []

  assert.equal(await starterRuntime(TEAM, never), undefined)
  assert.equal(now, 0, 'nothing was waited for')
})
