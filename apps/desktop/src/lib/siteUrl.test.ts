import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { changelogUrl, siteUrl } from './siteUrl.ts'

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

describe('changelogUrl', () => {
  const url = 'https://nuphos.ai/changelog/a'

  it('names the language of the address', () => {
    assert.equal(changelogUrl(url, 'en'), `${url}?lang=en`)
    assert.equal(changelogUrl(url, 'zh-TW'), 'https://nuphos.ai/zh-TW/changelog/a?lang=zh-TW')
    assert.equal(changelogUrl(url, 'ja'), 'https://nuphos.ai/ja/changelog/a?lang=ja')
  })

  it('names English when the website lacks the language', () => {
    assert.equal(changelogUrl(url, 'fr'), `${url}?lang=en`)
    assert.equal(
      changelogUrl('https://nuphos.ai/changelog', 'fr'),
      'https://nuphos.ai/changelog?lang=en',
    )
  })

  it('keeps the rest of the address and names the language once', () => {
    assert.equal(
      changelogUrl(`${url}?lang=ko&from=app&lang=th#part`, 'ja'),
      'https://nuphos.ai/ja/changelog/a?lang=ja&from=app#part',
    )
  })
})
