import assert from 'node:assert/strict'
import { before, mock, test } from 'node:test'

const icons: string[] = []
const badges: string[] = []
let applyAppIcon: (icon: string) => void
let setDockBadge: (count: unknown) => void

before(async () => {
  mock.module('electron', {
    namedExports: {
      app: {
        getAppPath: () => '/Applications/Nuphos.app/Contents/Resources/app.asar',
        isPackaged: true,
        dock: {
          setIcon: (icon: string) => icons.push(icon),
          setBadge: (badge: string) => badges.push(badge),
        },
      },
    },
  })
  ;({ applyAppIcon, setDockBadge } = await import('./app-icon.ts'))
})

// main.js is an ES module: a bare __dirname here threw at startup and no window opened.
test('sets the Dock icon from the packaged renderer files', () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  applyAppIcon('A')
  assert.deepEqual(icons, [
    '/Applications/Nuphos.app/Contents/Resources/app.asar/dist/app-icons/A.png',
  ])
})

// The Dock showed no count at all, however much was unread.
test('shows the unread count on the Dock and clears it at zero', () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  badges.length = 0
  setDockBadge(3)
  setDockBadge(0)
  setDockBadge(1.5)
  assert.deepEqual(badges, ['3', '', ''])
})
