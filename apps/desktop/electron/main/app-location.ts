// Where a Mac copy of the app runs from, as far as updating goes. Squirrel.Mac
// refuses to update a copy on a read-only volume: a mounted disk image, or the
// random read-only path macOS runs a downloaded app from until Finder moves it
// (App Translocation, which is why Squirrel's message mentions Downloads).
//
// Runtime imports stay free of Electron so this loads under plain `node --test`.

import { accessSync, constants, existsSync } from 'node:fs'
import path from 'node:path'

export type AppLocation =
  | { kind: 'writable' }
  /** movable: the app can move itself into Applications (app.moveToApplicationsFolder). */
  | { kind: 'read-only'; movable: boolean }

export type ReadOnlyLocation = Extract<AppLocation, { kind: 'read-only' }>

/** The .app bundle around the executable, Nuphos.app/Contents/MacOS/Nuphos. */
export function bundlePath(execPath: string): string | null {
  const bundle = path.resolve(execPath, '..', '..', '..')

  return bundle.endsWith('.app') ? bundle : null
}

type Fs = { accessSync: typeof accessSync; existsSync: typeof existsSync }

export function appLocation(bundle: string, fs: Fs = { accessSync, existsSync }): AppLocation {
  try {
    fs.accessSync(bundle, constants.W_OK)

    return { kind: 'writable' }
  } catch (error) {
    // Not writable for another reason, such as a copy another user installed:
    // Squirrel reports that itself, and moving would not help.
    if ((error as NodeJS.ErrnoException).code !== 'EROFS') return { kind: 'writable' }
  }

  return readOnlyLocation(bundle, fs.existsSync)
}

/** A bundle known to be on a read-only volume, and whether it can move itself. */
export function readOnlyLocation(
  bundle: string,
  exists: typeof existsSync = existsSync,
): ReadOnlyLocation {
  // A translocated copy hides where it came from. With a copy of the same name in
  // Applications it may be that very copy, which moving would put in the Trash.
  const translocated = bundle.includes('/AppTranslocation/')
  const inApplications = exists(path.join('/Applications', path.basename(bundle)))

  return { kind: 'read-only', movable: !(translocated && inApplications) }
}
