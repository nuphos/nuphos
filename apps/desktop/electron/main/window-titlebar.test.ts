import assert from 'node:assert/strict'
import test from 'node:test'

import {
  syncTitleBarOverlay,
  TITLE_STRIP_H,
  titleBarOverlayFor,
  trackTitleBarOverlay,
} from './window-titlebar.ts'

import type { BrowserWindow, TitleBarOverlay } from 'electron'

function fakeWindow() {
  const calls: TitleBarOverlay[] = []
  const state = { zoom: 1, destroyed: false }
  const win = {
    isDestroyed: () => state.destroyed,
    webContents: { getZoomFactor: () => state.zoom },
    setTitleBarOverlay: (options: TitleBarOverlay) => calls.push(options),
  } as unknown as BrowserWindow

  return { calls, state, win }
}

test('Windows and Linux get native caption buttons as tall as the title strip', () => {
  for (const platform of ['win32', 'linux'] as const) {
    assert.deepEqual(titleBarOverlayFor(platform, { dark: true }), {
      titleBarOverlay: { color: '#00000000', symbolColor: '#b8b4ad', height: TITLE_STRIP_H },
    })
  }
})

test('macOS keeps its traffic-light controls instead of an overlay', () => {
  assert.deepEqual(titleBarOverlayFor('darwin', { dark: true }), {})
})

test('caption buttons follow the theme and page zoom, and skip calls that change nothing', () => {
  const { calls, state, win } = fakeWindow()

  trackTitleBarOverlay(win, 'win32')
  syncTitleBarOverlay(win, true)
  syncTitleBarOverlay(win, true)
  assert.equal(calls.length, 1)

  syncTitleBarOverlay(win, false)
  assert.equal(calls.at(-1)?.symbolColor, '#5c5852')

  state.zoom = 1.095
  syncTitleBarOverlay(win, false)
  assert.equal(calls.at(-1)?.height, 39, 'a whole number, as Electron requires')
})

test('windows without an overlay, and closed ones, are left alone', () => {
  const plain = fakeWindow()
  const mac = fakeWindow()
  const closed = fakeWindow()

  trackTitleBarOverlay(mac.win, 'darwin')
  trackTitleBarOverlay(closed.win, 'win32')
  closed.state.destroyed = true
  for (const { win } of [plain, mac, closed]) syncTitleBarOverlay(win, true)
  assert.deepEqual(
    [plain, mac, closed].map(({ calls }) => calls.length),
    [0, 0, 0],
  )
})
