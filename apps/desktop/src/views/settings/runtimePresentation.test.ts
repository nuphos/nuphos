import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runtimeRemovalDescription } from './runtimePresentation.ts'

import type { RuntimeInstance } from '../../types/runtime.ts'

const added = (online: boolean | undefined): RuntimeInstance => ({
  id: 'local_owner_box_codex_11111111-1111-4111-8111-111111111111',
  kind: 'local',
  provider: 'codex',
  label: 'Codex',
  status: 'active',
  createdAt: '',
  local: {
    deviceId: 'box',
    deviceLabel: 'MacBook Air',
    ownerUserId: 'owner',
    signedIn: true,
    instanceId: '11111111-1111-4111-8111-111111111111',
    ...(online === undefined ? {} : { online }),
  },
})

test('removing an offline computer’s agent says the computer deletes it when it is back', () => {
  const description = runtimeRemovalDescription(added(false))

  assert.match(description, /MacBook Air is offline/)
  assert.match(description, /next time it connects/)
})

test('removing an online computer’s agent keeps the immediate wording', () => {
  for (const online of [true, undefined]) {
    assert.equal(
      runtimeRemovalDescription(added(online)),
      'This removes the runtime and its sign-in from MacBook Air. Your conversation history stays in Nuphos.',
    )
  }
})

test("removing a person's own agent keeps the computer's CLI sign-in only where it uses it", () => {
  const own = (provider: RuntimeInstance['provider']): RuntimeInstance => ({
    ...added(true),
    id: `local_owner_box_${provider}`,
    provider,
    label: provider === 'codex' ? 'Codex' : 'Grok Build',
    local: { deviceId: 'box', deviceLabel: 'MacBook Air', ownerUserId: 'owner', signedIn: true },
  })

  assert.equal(
    runtimeRemovalDescription(own('codex')),
    'This removes Codex and its settings from MacBook Air. The CLI sign-in on MacBook Air is yours and stays.',
  )
  // Grok Build keeps its sign-in in its own home, which goes with it.
  assert.equal(
    runtimeRemovalDescription(own('grok')),
    'This removes the runtime and its sign-in from MacBook Air. Your conversation history stays in Nuphos.',
  )
})

test('a connected computer whose agent is absent is not called offline on removal', () => {
  const absent = added(false)

  absent.local = { ...absent.local!, probeError: 'The agent stopped.' }
  assert.doesNotMatch(runtimeRemovalDescription(absent), /is offline/)
})
