import assert from 'node:assert/strict'
import { before, mock, test } from 'node:test'

import { setMessages } from './i18n.ts'

import type * as ChangelogModule from './changelog.ts'
import type { Locale } from '../../src/i18n/languages.ts'

let cloud = false
let requests = 0
const urls: string[] = []
let refused: string[] = []
let changeLanguage: (() => void) | undefined
let finish: ((response: Response) => void) | undefined
let delayed = false
const feed = {
  version: 1,
  entries: [
    {
      slug: 'test',
      title: 'Test',
      summary: 'Test',
      date: '2026-11-19',
      coverUrl: 'https://nuphos.ai/test.png',
      url: 'https://nuphos.ai/changelog/test',
    },
  ],
}
let changelog: typeof ChangelogModule

before(async () => {
  mock.module('electron', { namedExports: { BrowserWindow: { getAllWindows: () => [] } } })
  mock.module('../api-endpoint.ts', { namedExports: { isNuphosCloud: () => cloud } })
  mock.module('./i18n-electron.ts', {
    namedExports: {
      onMainLocaleChange: (listener: () => void) => {
        changeLanguage = listener
      },
    },
  })
  mock.method(globalThis, 'fetch', (url: string) => {
    requests++
    urls.push(url)
    if (refused.includes(url)) return Promise.resolve(new Response('<html>', { status: 404 }))

    return delayed
      ? new Promise<Response>((resolve) => {
          finish = resolve
        })
      : Promise.resolve(Response.json(feed))
  })
  changelog = await import('./changelog.ts')
})

test('self-hosted polling makes no Cloud request', async () => {
  await changelog.fetchChangelogOnce()
  assert.equal(requests, 0)
  assert.deepEqual(changelog.getChangelogState(), { kind: 'unavailable' })
})

test('Cloud fetches its feed; a response after switching away is ignored', async () => {
  cloud = true
  await changelog.fetchChangelogOnce()
  assert.equal(requests, 1)
  assert.equal(changelog.getChangelogState().kind, 'ready')
  delayed = true
  const pending = changelog.fetchChangelogOnce()

  cloud = false
  finish?.(Response.json(feed))
  await pending
  assert.deepEqual(changelog.getChangelogState(), { kind: 'unavailable' })
})

const ENGLISH = 'https://nuphos.ai/changelog/feed.json'
const CHINESE = 'https://nuphos.ai/zh-TW/changelog/feed.json'

/** The addresses asked for by one fetch in `language`. */
async function asked(language: Locale) {
  cloud = true
  delayed = false
  setMessages({}, language)
  urls.length = 0
  await changelog.fetchChangelogOnce()

  return [...urls]
}

test('the feed is read in the language of the app, English where the website has none', async () => {
  assert.deepEqual(await asked('zh-TW'), [CHINESE])
  assert.deepEqual(await asked('en'), [ENGLISH])
  assert.deepEqual(await asked('fr'), [ENGLISH])
})

test('a language whose feed cannot be read shows the English one', async () => {
  refused = [CHINESE]
  assert.deepEqual(await asked('zh-TW'), [CHINESE, ENGLISH])
  assert.equal(changelog.getChangelogState().kind, 'ready')
  refused = [CHINESE, ENGLISH]
  await asked('zh-TW')
  assert.deepEqual(changelog.getChangelogState(), { kind: 'unavailable' })
  refused = []
})

test('changing the language reads the feed again, even during a request', async () => {
  await asked('en')
  mock.timers.enable({ apis: ['setInterval'] })
  delayed = true
  changelog.startChangelogPolling()
  setMessages({}, 'zh-TW')
  changeLanguage?.()
  delayed = false
  finish?.(Response.json(feed))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(urls, [ENGLISH, ENGLISH, CHINESE])
  changeLanguage?.()
  assert.equal(urls.at(-1), CHINESE)
  assert.equal(urls.length, 4)
  mock.timers.reset()
})
