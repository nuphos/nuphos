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
    nativeTheme: { shouldUseDarkColors: false },
  },
})

const { zoomForKey, zoomStepForKey } = await import('./zoom.ts')

/** A window's page: its zoom level, the steps sent to it, and its navigations. */
function page() {
  const navigated: (() => void)[] = []
  const sent: [string, unknown][] = []

  return {
    zoomLevel: 0,
    sent,
    send: (channel: string, value: unknown) => sent.push([channel, value]),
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

test('the keys zoom the window until its page claims them, then go to the page as steps', () => {
  const contents = page()
  const press = (step: 'in' | 'out' | 'reset') => zoomForKey(contents as never, step)

  press('in')
  assert.equal(contents.zoomLevel, 0.5)
  claim(contents, true)
  press('in')
  press('out')
  press('reset')
  assert.equal(contents.zoomLevel, 0.5, 'the window keeps its zoom while the page holds the keys')
  assert.deepEqual(contents.sent, [
    ['app:pageZoomKey', 'in'],
    ['app:pageZoomKey', 'out'],
    ['app:pageZoomKey', 'reset'],
  ])
  claim(contents, false)
  press('reset')
  assert.equal(contents.zoomLevel, 0)
  assert.equal(contents.sent.length, 3)
})

test('only a claim of true holds the keys, and only for the page that sent it', () => {
  const contents = page()
  const other = page()

  claim(contents, 'yes')
  zoomForKey(contents as never, 'in')
  claim(contents, true)
  zoomForKey(other as never, 'in')
  assert.equal(contents.zoomLevel, 0.5)
  assert.equal(other.zoomLevel, 0.5)
  assert.deepEqual([contents.sent, other.sent], [[], []])
})

test('a reload hands the zoom keys back to window zoom', () => {
  const contents = page()

  claim(contents, true)
  claim(contents, false)
  claim(contents, true)
  assert.equal(contents.navigateListeners(), 1)
  contents.navigate()
  zoomForKey(contents as never, 'out')
  assert.equal(contents.zoomLevel, -0.5)
  assert.deepEqual(contents.sent, [])
})
