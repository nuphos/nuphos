import { describe, expect, test } from 'bun:test'

import { sentContentHash } from './sent-content-hash'

const text = (value: string) => ({ type: 'text', text: value })
const photo = (url: string, filename = 'a.png') => ({
  type: 'file',
  mediaType: 'image/png',
  filename,
  url,
})
const upload = (groupId: string, status = 'ready') => ({ type: 'transfer-upload', groupId, status })
const hash = (...parts: unknown[]) => sentContentHash('person', parts)

describe('sentContentHash', () => {
  test('the same words and attachments are the same send', () => {
    expect(hash(text('hi'), upload('g1'))).toBe(hash(text('hi'), upload('g1')))
  })

  test.each([
    ['text', [text('hi')], [text('bye')]],
    ['split text', [text('ab'), text('c')], [text('a'), text('bc')]],
    ['upload', [upload('g1')], [upload('g2')]],
    ['inline photo', [photo('data:image/png;base64,AA')], [photo('data:image/png;base64,BB')]],
    ['link path', [photo('https://files.test/a?sig=1')], [photo('https://files.test/b?sig=1')]],
    [
      'file name',
      [photo('https://files.test/a', 'a.png')],
      [photo('https://files.test/a', 'b.png')],
    ],
    ['an added attachment', [text('hi')], [text('hi'), upload('g1')]],
  ])('a different %s is a different send', (_, first, second) => {
    expect(hash(...first)).not.toBe(hash(...second))
  })

  test('another sender is a different send', () => {
    expect(sentContentHash('a', [text('hi')])).not.toBe(sentContentHash('b', [text('hi')]))
  })

  test('a refreshed link signature, upload status and other parts do not count', () => {
    expect(hash(photo('https://files.test/a?sig=1'))).toBe(
      hash(photo('https://files.test/a?sig=2')),
    )
    expect(hash(upload('g1', 'uploading'))).toBe(hash(upload('g1')))
    expect(hash({ type: 'data-attachment', data: upload('g1') })).toBe(hash(upload('g1')))
    expect(hash(text('hi'), { type: 'step-start' }, text(''))).toBe(hash(text('hi')))
  })
})
