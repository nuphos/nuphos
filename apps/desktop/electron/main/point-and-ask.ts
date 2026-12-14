import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  app,
  BrowserWindow,
  globalShortcut,
  nativeImage,
  screen,
  shell,
  systemPreferences,
} from 'electron'

import { openAgentChat, openAppPath } from './deep-links'
import { bundleRoot } from './local-runtime'
import { readMacPermissions } from './mac-permissions'
import { createPointAndAsk, POINT_SHORTCUT, POINT_SHORTCUTS } from './point-and-ask-core.ts'
import { pointSnapshot } from './point-helper.ts'
import { windowTask } from './window-session'
import { focusedAppWindow, showMainWindow } from './windows'

import type { PointAsk, PointHudEvent, PointState } from '../../src/api/app-types'
import type { PointCapture } from './point-and-ask-core.ts'
import type { IpcMainInvokeEvent } from 'electron'

// Point and Ask's switch, shortcut and HUD (point-and-ask-core.ts). The HUD is one transparent
// panel over the display the pointer was on: it draws the marker, the outline and the card, and
// lets clicks through everywhere else. NUPHOS_POINT_DEV_FAKE=1 pictures a fixed display instead
// of the screen, without Screen Recording.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const supported =
  process.platform === 'darwin' && Number.parseInt(process.getSystemVersion(), 10) >= 14
const preferenceFile = () => path.join(app.getPath('userData'), 'point-and-ask.json')
const MICROPHONE_SETTINGS =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
/** Where pictures wait until their task sends them; removed on quit. */
let pictures: string | null = null
let hud: BrowserWindow | null = null
let ask: PointAsk | null = null
let asks = 0

function hudWindow() {
  if (hud && !hud.isDestroyed()) return hud
  const win = new BrowserWindow({
    type: 'panel',
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // Kept out of every capture, its own retries included.
  win.setContentProtection(true)
  win.setIgnoreMouseEvents(true, { forward: true })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const base = process.env.VITE_DEV_SERVER_URL || 'app://./index.html'

  win.loadURL(new URL('?point', base).toString()).catch((e: unknown) => {
    console.error('[point-hud]', e)
  })
  win.on('closed', () => {
    hud = null
  })
  hud = win

  return win
}

function notify(event: PointHudEvent) {
  if (hud && !hud.isDestroyed()) hud.webContents.send('point:hud', event)
}

/** What the HUD shows for a capture, placed relative to the display it covers. */
function pointAsk({ point, picture }: PointCapture): PointAsk {
  const display = picture.ok ? picture.display : screen.getDisplayNearestPoint(point).bounds
  const at = (p: { x: number; y: number }) => ({ x: p.x - display.x, y: p.y - display.y })
  const window = picture.ok ? picture.window : null
  const thumbnail = picture.ok
    ? nativeImage.createFromPath(picture.file).resize({ width: 640 }).toJPEG(80)
    : null

  return {
    id: ++asks,
    display,
    point: at(point),
    window: window && {
      app: window.app,
      title: window.title,
      bounds: { ...window.bounds, ...at(window.bounds) },
    },
    picture:
      picture.ok && thumbnail
        ? {
            thumbnail: `data:image/jpeg;base64,${thumbnail.toString('base64')}`,
            width: picture.width,
            height: picture.height,
          }
        : null,
    error: picture.ok ? null : picture.error,
    shortcut: readPreference().shortcut,
    ...windowTask(focusedAppWindow()),
  }
}

const pointAndAsk = createPointAndAsk({
  shortcuts: globalShortcut,
  cursor: () => screen.getCursorScreenPoint(),
  snapshot: (point) => {
    pictures ??= fs.mkdtempSync(path.join(app.getPath('temp'), 'nuphos-point-'))

    return pointSnapshot(bundleRoot(), pictures, point, {
      devFake: process.env.NUPHOS_POINT_DEV_FAKE === '1',
    })
  },
  hud: {
    open(capture) {
      ask = pointAsk(capture)
      const win = hudWindow()

      win.setBounds(ask.display)
      notify('ask')
      // Over the other app, which stays active; the card takes Return and typing.
      win.show()
    },
    key: notify,
  },
  deliver: (chat) => openAgentChat({ ...chat, teamId: ask?.teamId ?? undefined, send: true }, true),
  remove: (file) => void fs.promises.rm(file, { force: true }),
})

/** Ends the question, or the Sent notice; an unsent picture is discarded. */
function closeHud() {
  pointAndAsk.cancel()
  ask = null
  hud?.hide()
}

/** A HUD call, answered only when the HUD makes it: no other page sees the picture. */
function fromHud<A extends unknown[], R>(call: (...args: A) => R) {
  return (e: IpcMainInvokeEvent, ...args: A) =>
    hud && !hud.isDestroyed() && e.sender === hud.webContents ? call(...args) : undefined
}

/** The HUD's calls: read the question on screen, send it, or let it go. */
export const pointHudChannels = {
  'point:hudAsk': fromHud(() => ask),
  /** Into the task open when the question was asked (`current`), or a new one. */
  'point:hudSend': fromHud((question: unknown, teamId: unknown, current: unknown) => {
    if (!ask || typeof question !== 'string' || typeof teamId !== 'string') return false
    ask.teamId = teamId

    return pointAndAsk.send(question, current === true ? ask.sessionId : null)
  }),
  'point:hudClose': fromHud(closeHud),
  'point:hudRetry': fromHud(() => pointAndAsk.retry()),
  /** The HUD takes clicks only over its card; everywhere else they reach the app below. */
  'point:hudMouse': fromHud((captures: unknown) =>
    hud?.setIgnoreMouseEvents(captures !== true, { forward: true }),
  ),
  'point:hudOpenNuphos': fromHud((appPath: unknown) => {
    if (typeof appPath === 'string' && appPath.startsWith('/')) void openAppPath(appPath)
    else showMainWindow()
  }),
  'point:hudMicrophoneSettings': fromHud(() => shell.openExternal(MICROPHONE_SETTINGS)),
}

/** The switch and the shortcut chosen; off with the default shortcut until set. */
function readPreference() {
  let saved: { enabled?: unknown; shortcut?: unknown } = {}

  try {
    // A file holding `null` reads as never set too.
    saved = (JSON.parse(fs.readFileSync(preferenceFile(), 'utf8')) as typeof saved | null) ?? {}
  } catch {
    // Never set.
  }

  return {
    enabled: supported && saved.enabled === true,
    shortcut: POINT_SHORTCUTS.find((item) => item === saved.shortcut) ?? POINT_SHORTCUT,
  }
}

function savePreference(change: Partial<ReturnType<typeof readPreference>>) {
  const next = { ...readPreference(), ...change }

  fs.writeFileSync(preferenceFile(), JSON.stringify(next), 'utf8')
  pointAndAsk.setEnabled(next.enabled, next.shortcut)
}

export function pointState(): PointState {
  return {
    supported,
    ...readPreference(),
    shortcuts: POINT_SHORTCUTS,
    registered: pointAndAsk.registered,
    screenRecording: readMacPermissions()?.screen ?? false,
    microphone: supported ? systemPreferences.getMediaAccessStatus('microphone') : 'unknown',
  }
}

export function setPointEnabled(enabled: boolean): PointState {
  if (supported) {
    savePreference({ enabled })
    if (!enabled) closeHud()
  }

  return pointState()
}

export function setPointShortcut(shortcut: string): PointState {
  if (supported && POINT_SHORTCUTS.includes(shortcut)) savePreference({ shortcut })

  return pointState()
}

/** macOS asks only once; after that the grant is changed in System Settings. */
export async function askPointMicrophone(): Promise<PointState> {
  if (!supported) return pointState()
  if (systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') {
    await systemPreferences.askForMediaAccess('microphone')
  } else {
    await shell.openExternal(MICROPHONE_SETTINGS)
  }

  return pointState()
}

export function initPointAndAsk() {
  const { enabled, shortcut } = readPreference()

  pointAndAsk.setEnabled(enabled, shortcut)
}

export function disposePointAndAsk() {
  hud?.destroy()
  if (pictures) fs.rmSync(pictures, { recursive: true, force: true })
}
