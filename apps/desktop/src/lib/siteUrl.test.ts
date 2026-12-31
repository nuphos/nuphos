import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { siteUrl } from './siteUrl.ts'

describe('siteUrl', () => {
  it('puts the languages the website has in front of the path', () => {
    const url = 'https://nuphos.ai/changelog/a'

    assert.equal(siteUrl(url, 'zh-TW'), 'https://nuphos.ai/zh-TW/changelog/a')
    assert.equal(siteUrl(url, 'ja'), 'https://nuphos.ai/ja/changelog/a')
    assert.equal(siteUrl(url, 'en'), url)
    assert.equal(siteUrl(url, 'fr'), url)
  })

  it('leaves another website alone', () => {
    assert.equal(siteUrl('https://example.com/a', 'ja'), 'https://example.com/a')
  })
})
