import { app, BrowserWindow } from 'electron'

import { captureMain, captureMainException } from '../analytics.ts'
import { showAppDialog } from '../app-dialog.ts'

import { t } from './i18n.ts'
import { updateLocation } from './updater.ts'

import type { ReadOnlyLocation } from './app-location.ts'

/** Electron's error when someone cancels the administrator prompt. */
const CANCELED = 'User rejected the authorization request'

const parentWindow = () =>
  BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().at(0) ?? null

/** Asked once per launch while this copy runs from a read-only volume, since it never
 * updates there. Moving quits the app and reopens it from Applications. */
export async function offerMoveIfReadOnly(localeLoaded: Promise<void>) {
  const location = updateLocation()

  if (location.kind !== 'read-only') return
  await localeLoaded
  await offerMove(location)
}

async function offerMove(location: ReadOnlyLocation) {
  captureMain('update_blocked_read_only', { movable: location.movable })
  if (!location.movable) {
    await showAppDialog(parentWindow(), {
      title: t('Updates'),
      message: t("Nuphos can't update from here"),
      detail: t(
        "macOS runs this copy of Nuphos from a temporary read-only location, so updates can't install. Quit Nuphos, move it into Applications with Finder (or out and back in if it's already there), then open it from Applications.",
      ),
    })

    return
  }
  const confirmed = await showAppDialog(parentWindow(), {
    title: t('Updates'),
    message: t("Nuphos can't update from here"),
    detail: t(
      "Nuphos is running from a disk image or the Downloads folder, which macOS keeps read-only, so updates can't install. Move it to Applications and Nuphos reopens from there. A copy already in Applications is replaced.",
    ),
    confirmLabel: t('Move to Applications'),
  })

  if (!confirmed) return
  try {
    // On success Electron quits this copy and opens the one in Applications.
    app.moveToApplicationsFolder()
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))

    if (err.message === CANCELED) return
    captureMainException(err, { kind: 'move_to_applications_failed' })
    await showAppDialog(parentWindow(), {
      title: t('Updates'),
      message: t("Couldn't move Nuphos to Applications"),
      detail: t('Drag Nuphos to the Applications folder in Finder, then open it from there.'),
    })
  }
}
