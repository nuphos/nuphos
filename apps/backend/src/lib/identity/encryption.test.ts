import { describe, expect, test } from 'bun:test'

import { capabilities, cutTitle, isSealedTitle, sealedFor } from '@/lib/identity/encryption'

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

describe('a sealed name', () => {
  const envelope = (length: number) => `e2e1.1.${'A'.repeat(length)}`
  const name = `sealed-for:name:${envelope(300)}`

  test('is one whole envelope that says it is a name', () => {
    expect(isSealedTitle(name)).toBe(true)
    // 200 characters that take three bytes each, the most a chat's name holds.
    expect(isSealedTitle(`sealed-for:name:${envelope(Math.ceil((644 * 4) / 3))}`)).toBe(true)
    for (const other of [
      undefined,
      'Olive',
      envelope(300),
      `sealed-for:chat-1:${envelope(300)}`,
      `sealed-for:name:${envelope(58)}`,
      `sealed-for:name:${envelope(901)}`,
      `${name} and words`,
      `${name}\n`,
      `words ${name}`,
    ])
      expect(isSealedTitle(other)).toBe(false)
  })

  test('is kept whole where words are cut', () => {
    expect(cutTitle(name, 40)).toBe(name)
    expect(cutTitle('x'.repeat(41), 40)).toBe('x'.repeat(40))
    expect(cutTitle(`${name} and words`, 40)).toHaveLength(40)
  })

  test('keeps its own mark in a page of a chat, where posts get the chat’s', () => {
    expect(sealedFor('chat-1', `${name} said ${envelope(80)}`)).toBe(
      `${name} said sealed-for:chat-1:${envelope(80)}`,
    )
  })
})
