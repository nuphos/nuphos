import { describe, expect, test } from 'bun:test'

import { capabilities } from '@/lib/identity/encryption'

describe('capabilities', () => {
  test('a team that is not encrypted keeps every server feature', () => {
    for (const state of [undefined, 'off'] as const)
      expect(capabilities(state)).toEqual({
        cloudSearch: true,
        memory: true,
        pushPreviews: true,
        serverTitles: true,
        liveVoice: 'available',
        channelBridges: true,
        plaintextTurns: true,
      })
  })

  test('from the moment it starts enabling, nothing on the server reads its text', () => {
    for (const state of ['enabling', 'on'] as const)
      expect(capabilities(state)).toEqual({
        cloudSearch: false,
        memory: false,
        pushPreviews: false,
        serverTitles: false,
        liveVoice: 'notice',
        channelBridges: false,
        plaintextTurns: false,
      })
  })

  test('an administrator can turn memory off without touching anything else', () => {
    expect(capabilities('off', true)).toEqual({ ...capabilities('off'), memory: false })
  })

  test('memory stays off in an encrypted team whatever the setting', () => {
    expect(capabilities('on', false).memory).toBe(false)
  })
})
