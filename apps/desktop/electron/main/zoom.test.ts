import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

type Listener = (event: { sender: unknown }, value: unknown) => void

const listeners = new Map<string, Listener>()

mock.module('electron', {
  namedExports: {
    ipcMain: {
      on: (channel: string, listener: Listener) => {
        listeners.set(channel, listener)
      },
    },
    BrowserWindow: { fromWebContents: () => null },
  },
})

const { pageZoomKeysClaimed, zoomStepForKey } = await import('./zoom.ts')

function page() {
  const navigated: (() => void)[] = []

  return {
    on: (name: string, listener: () => void) => {
      if (name === 'did-navigate') navigated.push(listener)
    },
    navigate: () => navigated.forEach((listener) => listener()),
    navigateListeners: () => navigated.length,
  }
}

const claim = (sender: unknown, value: unknown) =>
  listeners.get('app:pageZoomKeysClaimed')?.({ sender }, value)

test('zoomStepForKey maps = + - 0 and nothing else', () => {
  assert.equal(zoomStepForKey('='), 'in')
  assert.equal(zoomStepForKey('+'), 'in')
  assert.equal(zoomStepForKey('-'), 'out')
  assert.equal(zoomStepForKey('0'), 'reset')
  assert.equal(zoomStepForKey('1'), null)
})

test('a page holds the zoom keys from its claim until it lets go', () => {
  const contents = page()

  assert.equal(pageZoomKeysClaimed(contents as never), false)
  claim(contents, true)
  assert.equal(pageZoomKeysClaimed(contents as never), true)
  assert.equal(pageZoomKeysClaimed(page() as never), false)
  claim(contents, false)
  assert.equal(pageZoomKeysClaimed(contents as never), false)
  claim(contents, 'yes')
  assert.equal(pageZoomKeysClaimed(contents as never), false)
})

test('a reload hands the zoom keys back to page zoom', () => {
  const contents = page()

  claim(contents, true)
  claim(contents, false)
  claim(contents, true)
  assert.equal(contents.navigateListeners(), 1)
  contents.navigate()
  assert.equal(pageZoomKeysClaimed(contents as never), false)
})
