import assert from 'node:assert/strict'
import { before, beforeEach, mock, test } from 'node:test'

import type * as TrayModule from './tray.ts'

type Item = { label?: string; type?: string; click?: () => void }

const made: FakeTray[] = []
let quits = 0
let iconFound = true

class FakeTray {
  tooltip = ''
  menu: Item[] = []
  listeners: Record<string, () => void> = {}
  constructor() {
    made.push(this)
  }
  setToolTip(text: string) {
    this.tooltip = text
  }
  setContextMenu(menu: Item[]) {
    this.menu = menu
  }
  on(event: string, listener: () => void) {
    this.listeners[event] = listener
  }
}

function fakeImage(empty: boolean) {
  const image = {
    empty,
    isEmpty: () => image.empty,
    resize: () => fakeImage(false),
    toPNG: () => Buffer.alloc(0),
    addRepresentation: () => {
      image.empty = false
    },
  }

  return image
}

/** A window as `windows.ts` hands it over; `close()` runs its close handler like Electron. */
function appWindow() {
  const listeners: ((event: { preventDefault(): void }) => void)[] = []
  const win = {
    hidden: false,
    prevented: false,
    hide: () => {
      win.hidden = true
    },
    on: (_event: 'close', listener: (event: { preventDefault(): void }) => void) => {
      listeners.push(listener)
    },
    close: () => {
      for (const listener of listeners)
        listener({
          preventDefault: () => {
            win.prevented = true
          },
        })
    },
  }

  return win
}

let tray: typeof TrayModule
const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
const onPlatform = (value: NodeJS.Platform) =>
  Object.defineProperty(process, 'platform', { ...platform, value })
const last = () => true
const noop = () => {
  // Nothing to show.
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
      Menu: { buildFromTemplate: (items: Item[]) => items },
      nativeImage: {
        createFromPath: () => fakeImage(!iconFound),
        createEmpty: () => fakeImage(true),
      },
      Tray: FakeTray,
    },
  })
  tray = await import('./tray.ts')
})

beforeEach(() => {
  made.length = 0
  quits = 0
  iconFound = true
})

test('on a Mac closing the last window hides it, with no tray', () => {
  onPlatform('darwin')
  const win = appWindow()

  tray.closeLastWindowToTray(win, last, noop)
  win.close()
  assert.equal(made.length, 0)
  assert.equal(win.prevented, true)
  assert.equal(win.hidden, true)
})

test('on Linux closing the last window still quits the app', () => {
  onPlatform('linux')
  const win = appWindow()

  tray.closeLastWindowToTray(win, last, noop)
  win.close()
  assert.equal(made.length, 0)
  assert.equal(win.prevented, false)
  assert.equal(win.hidden, false)
})

test('on Windows with no icon image there is no tray, so closing still quits', () => {
  onPlatform('win32')
  iconFound = false
  const win = appWindow()

  tray.closeLastWindowToTray(win, last, noop)
  win.close()
  assert.equal(made.length, 0)
  assert.equal(win.prevented, false)
})

test('on Windows closing the last window hides it in the notification area', () => {
  onPlatform('win32')
  let shown = 0
  const win = appWindow()

  tray.closeLastWindowToTray(win, last, () => {
    shown += 1
  })
  win.close()
  assert.equal(win.prevented, true, 'closing the last window does not quit the app')
  assert.equal(win.hidden, true, 'closing the last window hides it')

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

  tray.closeLastWindowToTray(appWindow(), last, noop)
  assert.equal(made.length, 1, 'a second window keeps the one icon')
})

test('on Windows a window that is not the last one, or a quit, still closes', () => {
  onPlatform('win32')
  const win = appWindow()

  tray.closeLastWindowToTray(win, () => false, noop)
  win.close()
  assert.equal(win.prevented, false)
  assert.equal(win.hidden, false)
  onPlatform(platform.value as NodeJS.Platform)
})
