import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { TransferUploadPart } from './parts'

let resolve: () => Promise<unknown> = () => Promise.reject(new Error('unset'))

const dom = new Window()

const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { api } = await import('../../../api')

Object.assign(api, { fileTransferResolve: () => resolve() })
const { UploadedFilesCard } = await import('./uploadedFilesCard')
const { createRoot } = await import('react-dom/client')

const EXPIRED = 'File expired — no longer available.'
const settle = () => new Promise((done) => setTimeout(done, 0))

const upload = (...names: string[]): TransferUploadPart => ({
  type: 'transfer-upload',
  groupId: 'group-1',
  status: 'ready',
  files: names.map((fileName) => ({ fileName, size: 2048, status: 'ready' })),
})

const readable = (...names: string[]) => ({
  id: 'group-1',
  files: names.map((fileName) => ({
    id: fileName,
    fileName,
    contentType: fileName.endsWith('.jpg') ? 'image/jpeg' : 'text/plain',
    status: 'ready',
    size: 2048,
    downloadUrl: `https://example.test/${fileName}`,
  })),
})

const refused = (code: string) => () =>
  Promise.reject(
    new Error(
      `__ATLAS_API_ERROR__${JSON.stringify({ message: 'Could not read the files', code })}`,
    ),
  )

async function withCard(
  part: TransferUploadPart,
  fetch: () => Promise<unknown>,
  check: (card: {
    tiles: () => string[]
    pictures: () => number
    retry: () => HTMLButtonElement | undefined
  }) => Promise<void> | void,
) {
  resolve = fetch
  const container = dom.document.createElement('div') as unknown as HTMLElement

  dom.document.body.append(container as never)
  const root = createRoot(container)

  await act(async () => {
    root.render(createElement(UploadedFilesCard, { part, teamId: 'team-1' }))
    await settle()
  })
  try {
    await check({
      tiles: () => [...container.querySelectorAll('.attachment-tile')].map((e) => e.textContent),
      pictures: () => container.querySelectorAll('img').length,
      retry: () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Retry'),
    })
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
}

for (const code of ['transfer_expired', 'transfer_not_found'])
  test(`files refused as ${code} keep their names and say they expired`, () =>
    withCard(upload('garden.jpg', 'notes.txt'), refused(code), ({ tiles, retry }) => {
      assert.deepEqual(tiles(), [`garden.jpg${EXPIRED}`, `notes.txt${EXPIRED}`])
      assert.equal(retry(), undefined)
    }))

test('a message with only a text file says it expired too', () =>
  withCard(upload('notes.txt'), refused('transfer_expired'), ({ tiles }) => {
    assert.deepEqual(tiles(), [`notes.txt${EXPIRED}`])
  }))

// A missing chat is a 404 as well, and a lost connection has no code at all.
for (const [name, fetch] of [
  ['a missing chat', refused('not_found')],
  ['no access', refused('forbidden')],
  ['a server error', refused('internal_error')],
  ['a lost connection', () => Promise.reject(new Error('offline'))],
] as const)
  test(`${name} reads as unavailable, never as expired`, () =>
    withCard(upload('garden.jpg'), fetch, ({ tiles, retry }) => {
      assert.deepEqual(tiles(), ['garden.jpgUnavailableRetry'])
      assert.ok(retry())
    }))

test('Retry brings the files back', () =>
  withCard(
    upload('garden.jpg', 'notes.txt'),
    () => Promise.reject(new Error('offline')),
    async ({ tiles, pictures, retry }) => {
      const button = retry()

      assert.ok(button, 'A failed read offers no Retry')
      resolve = () => Promise.resolve(readable('garden.jpg', 'notes.txt'))
      await act(async () => {
        button.click()
        await settle()
      })
      assert.equal(pictures(), 1)
      // The photo's own tile has no words.
      assert.deepEqual(tiles(), ['', 'notes.txtTXT · 2.0 KB'])
      assert.equal(retry(), undefined)
    },
  ))

test('files that can be read look as before', () =>
  withCard(
    upload('notes.txt'),
    () => Promise.resolve(readable('notes.txt')),
    ({ tiles }) => {
      assert.deepEqual(tiles(), ['notes.txtTXT · 2.0 KB'])
    },
  ))
