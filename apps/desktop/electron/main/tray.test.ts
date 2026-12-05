import assert from 'node:assert/strict'
import { before, beforeEach, mock, test } from 'node:test'

import type * as TrayModule from './tray.ts'
import type { BrowserWindow } from 'electron'

type Item = { label?: string; type?: string; click?: () => void }
type FakeWindow = { visible: boolean; destroyed: boolean }

const made: FakeTray[] = []
let quits = 0

class FakeTray {
  image: unknown
  tooltip = ''
  menu: Item[] = []
  listeners: Record<string, () => void> = {}
  destroyed = false
  constructor(image: unknown) {
    this.image = image
    made.push(this)
  }
  setToolTip(text: string) {
    this.tooltip = text
  }
  setContextMenu(menu: Item[]) {
    this.menu = menu
  }
  setImage(image: unknown) {
    this.image = image
  }
  on(event: string, listener: () => void) {
    this.listeners[event] = listener
  }
  destroy() {
    this.destroyed = true
  }
}

const noop = () => {
  // Nothing to do.
}
const fakeImage = (size = 0): Record<string, unknown> => ({
  isEmpty: () => false,
  resize: ({ width }: { width: number }) => fakeImage(width),
  toPNG: () => Buffer.from([size]),
  addRepresentation: noop,
  size,
})
const appWindow = (state: FakeWindow) =>
  ({
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
  }) as unknown as BrowserWindow

let tray: typeof TrayModule
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const onPlatform = (value: NodeJS.Platform) =>
  Object.defineProperty(process, 'platform', { ...platform, value })
const settle = () => new Promise((resolve) => setImmediate(resolve))
const pending = () => {
  let answer: (found: boolean) => void = noop
  const ask = () =>
    new Promise<boolean>((resolve) => {
      answer = resolve
    })

  return { ask, answer: (found: boolean) => answer(found) }
}

before(async () => {
  mock.module('electron', {
    namedExports: {
      app: {
        getPath: () => '/nonexistent',
        getAppPath: () => '/nonexistent/app.asar',
        isPackaged: false,
        quit: () => {
          quits += 1
        },
        on: noop,
        getPreferredSystemLanguages: () => ['en'],
      },
      BrowserWindow: { getAllWindows: () => [] },
      Menu: { buildFromTemplate: (items: Item[]) => items },
      nativeImage: { createFromPath: () => fakeImage(1024), createEmpty: () => fakeImage() },
      Tray: FakeTray,
    },
  })
  tray = await import('./tray.ts')
})

beforeEach(() => {
  made.length = 0
  quits = 0
})

test('on a Mac closing the last window hides the app, with no tray', async () => {
  onPlatform('darwin')
  await tray.installTray(noop)
  assert.equal(made.length, 0)
  assert.equal(tray.closeHidesLastWindow(appWindow({ visible: true, destroyed: false })), true)
})

test('on Linux with no tray host the app keeps quitting on close', async () => {
  onPlatform('linux')
  await tray.installTray(noop, async () => false)
  assert.equal(made.length, 0)
  assert.equal(quits, 0, 'nothing was hidden, so nothing quits')
  assert.equal(tray.closeHidesLastWindow(appWindow({ visible: true, destroyed: false })), false)
})

test('a close while the tray is still unknown hides, then quits when there is none', async () => {
  onPlatform('linux')
  const host = pending()
  const install = tray.installTray(noop, host.ask)
  const win: FakeWindow = { visible: true, destroyed: false }

  assert.equal(tray.closeHidesLastWindow(appWindow(win)), true)
  win.visible = false
  host.answer(false)
  await install
  assert.equal(made.length, 0)
  assert.equal(quits, 1)
  assert.equal(tray.closeHidesLastWindow(appWindow(win)), false)
})

test('an answer that lands once the window closed for a quit does not quit again', async () => {
  onPlatform('linux')
  const host = pending()
  const install = tray.installTray(noop, host.ask)
  const win: FakeWindow = { visible: true, destroyed: false }

  assert.equal(tray.closeHidesLastWindow(appWindow(win)), true)
  win.visible = false
  win.destroyed = true
  host.answer(false)
  await install
  assert.equal(quits, 0)
})

test('with a tray, close hides the app; the menu opens it and quits for real', async () => {
  onPlatform('linux')
  let host = true
  let shown = 0
  const show = () => {
    shown += 1
  }

  await tray.installTray(show, async () => host)
  assert.equal(made.length, 1)
  const [icon] = made

  assert.equal(icon.tooltip, 'Nuphos')
  assert.deepEqual(
    icon.menu.map((item) => item.label ?? item.type),
    ['Open Nuphos', 'separator', 'Quit Nuphos'],
  )
  icon.menu[0].click?.()
  icon.listeners.click?.()
  assert.equal(shown, 2)
  icon.menu[2].click?.()
  assert.equal(quits, 1)
  quits = 0

  await tray.installTray(show, async () => host)
  assert.equal(made.length, 1, 'a second install keeps the one icon')

  mock.timers.enable({ apis: ['setInterval'] })
  const win: FakeWindow = { visible: true, destroyed: false }

  assert.equal(tray.closeHidesLastWindow(appWindow(win)), true)
  win.visible = false
  await settle()
  assert.equal(icon.destroyed, false)
  assert.equal(quits, 0)

  host = false
  mock.timers.tick(30_000)
  await settle()
  assert.equal(icon.destroyed, true, 'a tray that goes while the app is hidden takes the icon')
  assert.equal(quits, 1, 'and the hidden app quits')
  assert.equal(tray.closeHidesLastWindow(appWindow(win)), false)
  mock.timers.reset()
  onPlatform(platform.value as NodeJS.Platform)
})
