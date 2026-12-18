import { describe, expect, test } from 'bun:test'

import { DERIVED_AVATARS, derivedAvatar } from '@/lib/agent/bot-avatars'

import { eventText, faceJpeg, joinWords } from './meetings'

import type { RecallEvent } from './meetings'

describe('joinWords', () => {
  test('spaces Latin words and glues CJK characters', () => {
    expect(joinWords([{ text: 'check' }, { text: 'staging' }])).toBe('check staging')
    expect(joinWords([{ text: '幫' }, { text: '我' }, { text: '看' }, { text: 'pod' }])).toBe(
      '幫我看 pod',
    )
  })
})

describe('eventText', () => {
  const event = (name: string, data: RecallEvent['data']['data']): RecallEvent => ({
    event: name,
    data: { data, bot: { id: 'bot-1' } },
  })

  test('says why speech is not heard when transcription fails', () => {
    expect(
      eventText(
        event('transcript.failed', { sub_code: 'provider_connection_failed' }),
        'Secretary',
      ),
    ).toBe(
      "Speech recognition failed in this meeting (provider_connection_failed), so speech can't be heard. The chat still works.",
    )
  })

  test('turns speech and chat into message text', () => {
    expect(eventText(event('transcript.data', { words: [{ text: 'hello' }] }), 'Secretary')).toBe(
      'hello',
    )
    expect(
      eventText(
        event('participant_events.chat_message', {
          participant: { name: 'Can' },
          data: { text: 'hi' },
        }),
        'Secretary',
      ),
    ).toBe('[chat] hi')
  })

  test('drops the bot’s own chat, empty speech and other events', () => {
    const own = event('participant_events.chat_message', {
      participant: { name: 'Secretary' },
      data: { text: 'hi' },
    })

    expect(eventText(own, 'Secretary')).toBeUndefined()
    expect(eventText(event('transcript.data', { words: [] }), 'Secretary')).toBeUndefined()
    expect(eventText(event('participant_events.join', {}), 'Secretary')).toBeUndefined()
  })
})

describe('faceJpeg', () => {
  test('every bot face has a JPEG for the call', async () => {
    for (const avatar of DERIVED_AVATARS) {
      const jpeg = Buffer.from(await faceJpeg({ sessionId: 's', avatar }), 'base64')

      expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
    }
  })

  test('a face added as data has no picture and uses the derived one', async () => {
    expect(await faceJpeg({ sessionId: 'abc', avatar: '99-added-later' })).toBe(
      await faceJpeg({ sessionId: 'abc' }),
    )
  })

  test('a conversation without a picked face uses the one its id selects', async () => {
    expect(await faceJpeg({ sessionId: 'abc' })).toBe(
      await faceJpeg({ sessionId: 'x', avatar: derivedAvatar('abc') }),
    )
  })
})
