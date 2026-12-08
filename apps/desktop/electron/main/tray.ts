import { app, Menu, nativeImage, Tray } from 'electron'

import { appIconFile, readAppIcon } from './app-icon.ts'
import { PRODUCT_NAME } from './env.ts'
import { onMainLocaleChange } from './i18n-electron.ts'
import { t } from './i18n.ts'

type AppWindow = {
  hide(): void
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): void
}

let tray: Tray | null = null

function trayImage() {
  const source = nativeImage.createFromPath(appIconFile(readAppIcon()))
  const image = nativeImage.createEmpty()

  if (source.isEmpty()) return source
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

/** The Windows notification-area icon, made once. Without an image there is none. */
function installTray(show: () => void) {
  if (tray || process.platform !== 'win32') return
  const image = trayImage()

  if (image.isEmpty()) return
  tray = new Tray(image)
  tray.setToolTip(PRODUCT_NAME)
  tray.setContextMenu(trayMenu(show))
  tray.on('click', show)
  onMainLocaleChange(() => tray?.setContextMenu(trayMenu(show)))
}

/**
 * Closing the last window hides it instead of quitting where the app lives on without one:
 * on a Mac, and on Windows from its notification-area icon, which opens it again or quits.
 * The local runtime, and with it "This computer", stays online. Linux still quits.
 */
export function closeLastWindowToTray(
  win: AppWindow,
  isLastWindow: () => boolean,
  show: () => void,
) {
  installTray(show)
  win.on('close', (event) => {
    if (!isLastWindow() || (process.platform !== 'darwin' && !tray)) return
    event.preventDefault()
    win.hide()
  })
}
