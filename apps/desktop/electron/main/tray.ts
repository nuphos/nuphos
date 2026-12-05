import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

import { app, Menu, nativeImage, Tray } from 'electron'

import { readAppIcon } from './app-icon.ts'
import { PRODUCT_NAME } from './env.ts'
import { onMainLocaleChange } from './i18n-electron.ts'
import { t } from './i18n.ts'

import type { BrowserWindow } from 'electron'

let tray: Tray | null = null
let installing = false
let probing: Promise<boolean> | null = null
let hasHost: () => Promise<boolean> = () => Promise.resolve(true)
let hiddenWindow: BrowserWindow | null = null
let quitting = false
let watch: ReturnType<typeof setInterval> | null = null

const WATCH_HIDDEN_MS = 30_000
const appHidden = () =>
  hiddenWindow !== null && !hiddenWindow.isDestroyed() && !hiddenWindow.isVisible()

/**
 * Whether closing `win`, the last app window, hides the app instead of quitting it. A Mac
 * app always outlives its windows; on Windows and Linux only while its icon sits in the
 * tray, where the person can open it again or quit it. On Linux the tray can be gone, or not
 * known yet at launch: the window hides, and the app quits if no tray turns out to show the
 * icon, then or later while that window stays hidden.
 */
export function closeHidesLastWindow(win: BrowserWindow): boolean {
  if (process.platform === 'darwin') return true
  if (process.platform !== 'linux') return tray !== null
  if (!tray && !probing) return false
  hiddenWindow = win
  if (!probing) void probeTrayHost()
  watch ??= setInterval(() => {
    if (!appHidden()) stopWatch()
    else if (!probing) void probeTrayHost()
  }, WATCH_HIDDEN_MS)
  watch.unref?.()

  return true
}

function stopWatch() {
  if (watch) clearInterval(watch)
  watch = null
}

/** Asks for the tray once at a time; with none, the icon goes and a hidden app quits. */
async function probeTrayHost(): Promise<boolean> {
  probing ??= hasHost().finally(() => {
    probing = null
  })
  const found = await probing

  if (!found) dropTray()

  return found
}

function dropTray() {
  stopWatch()
  tray?.destroy()
  tray = null
  console.warn('[tray] no tray on this desktop; closing the last window quits the app')
  // A quit under way, the update restart included, closes the windows on its own.
  if (appHidden() && !quitting) app.quit()
}

const run = async (file: string, args: string[]) =>
  (await promisify(execFile)(file, args, { timeout: 2000 })).stdout

/**
 * Electron shows a Linux tray icon through StatusNotifierItem, and a panel shows it only when
 * it registered as a host with the watcher. GNOME without the AppIndicator extension has
 * neither, and the icon would never appear: the app would then vanish on close with no way
 * to quit it, so there it keeps quitting as before.
 */
export async function linuxHasTrayHost(): Promise<boolean> {
  const watcher = 'org.kde.StatusNotifierWatcher'
  const objectPath = '/StatusNotifierWatcher'
  const property = 'IsStatusNotifierHostRegistered'
  const probes: [string, string[]][] = [
    [
      'gdbus',
      [
        'call',
        '--session',
        '--dest',
        watcher,
        '--object-path',
        objectPath,
        '--method',
        'org.freedesktop.DBus.Properties.Get',
        watcher,
        property,
      ],
    ],
    [
      'dbus-send',
      [
        '--session',
        '--print-reply',
        `--dest=${watcher}`,
        objectPath,
        'org.freedesktop.DBus.Properties.Get',
        `string:${watcher}`,
        `string:${property}`,
      ],
    ],
  ]

  for (const [file, args] of probes) {
    try {
      return /\btrue\b/.test(await run(file, args))
    } catch {
      // Tool missing or no session bus: try the next one.
    }
  }

  return false
}

function trayImage(icon: string) {
  // The same image as the Dock icon: electron-builder packs public/ into dist/.
  const source = nativeImage.createFromPath(
    path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public', 'app-icons', `${icon}.png`),
  )

  if (source.isEmpty()) return source
  if (process.platform !== 'win32') return source.resize({ width: 32, height: 32, quality: 'best' })
  const image = nativeImage.createEmpty()

  for (const scaleFactor of [1, 2]) {
    const size = 16 * scaleFactor

    image.addRepresentation({
      scaleFactor,
      buffer: source.resize({ width: size, height: size, quality: 'best' }).toPNG(),
    })
  }

  return image
}

function trayMenu(show: () => void) {
  return Menu.buildFromTemplate([
    { label: t('Open {account}', { account: PRODUCT_NAME }), click: show },
    { type: 'separator' },
    { label: t('Quit {app}', { app: PRODUCT_NAME }), click: () => app.quit() },
  ])
}

/** Puts the app in the Windows notification area or the Linux tray, where one is shown. */
export async function installTray(
  show: () => void,
  hasTrayHost: () => Promise<boolean> = linuxHasTrayHost,
): Promise<void> {
  if (installing || (process.platform !== 'win32' && process.platform !== 'linux')) return
  installing = true
  app.on('before-quit', () => {
    quitting = true
    stopWatch()
  })
  if (process.platform === 'linux') {
    hasHost = hasTrayHost
    if (!(await probeTrayHost())) {
      installing = false

      return
    }
  }
  const created = new Tray(trayImage(readAppIcon()))

  created.setToolTip(PRODUCT_NAME)
  created.setContextMenu(trayMenu(show))
  created.on('click', show)
  onMainLocaleChange(() => tray?.setContextMenu(trayMenu(show)))
  tray = created
}
