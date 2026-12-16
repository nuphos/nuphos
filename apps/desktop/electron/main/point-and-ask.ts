import fs from 'node:fs'
import path from 'node:path'

import { app, globalShortcut, screen, systemPreferences } from 'electron'

import { openAgentChat } from './deep-links'
import { bundleRoot } from './local-runtime'
import { readMacPermissions } from './mac-permissions'
import { createPointAndAsk, POINT_SHORTCUT } from './point-and-ask-core.ts'
import { pointSnapshot } from './point-helper.ts'

import type { PointState } from '../../src/api/app-types'

// Point and Ask's switch and shortcut (point-and-ask-core.ts). Off by default, and Settings has
// no switch for it yet: window.api.pointSetEnabled(true) turns it on. NUPHOS_POINT_DEV_FAKE=1
// pictures a fixed display instead of the screen, without Screen Recording.

const supported =
  process.platform === 'darwin' && Number.parseInt(process.getSystemVersion(), 10) >= 14
const preferenceFile = () => path.join(app.getPath('userData'), 'point-and-ask.json')
/** Where pictures wait until their task sends them; removed on quit. */
let pictures: string | null = null

const pointAndAsk = createPointAndAsk({
  shortcuts: globalShortcut,
  cursor: () => screen.getCursorScreenPoint(),
  snapshot: (point) => {
    pictures ??= fs.mkdtempSync(path.join(app.getPath('temp'), 'nuphos-point-'))

    return pointSnapshot(bundleRoot(), pictures, point, {
      devFake: process.env.NUPHOS_POINT_DEV_FAKE === '1',
    })
  },
  deliver: openAgentChat,
  remove: (file) => void fs.promises.rm(file, { force: true }),
})

function readEnabled() {
  try {
    return (
      (JSON.parse(fs.readFileSync(preferenceFile(), 'utf8')) as { enabled?: unknown }).enabled ===
      true
    )
  } catch {
    return false
  }
}

export function pointState(): PointState {
  return {
    supported,
    enabled: supported && readEnabled(),
    shortcut: POINT_SHORTCUT,
    registered: pointAndAsk.registered,
    screenRecording: readMacPermissions()?.screen ?? false,
    microphone: supported ? systemPreferences.getMediaAccessStatus('microphone') : 'unknown',
  }
}

export function setPointEnabled(enabled: boolean): PointState {
  if (supported) {
    fs.writeFileSync(preferenceFile(), JSON.stringify({ enabled }), 'utf8')
    pointAndAsk.setEnabled(enabled)
  }

  return pointState()
}

export function initPointAndAsk() {
  if (supported) pointAndAsk.setEnabled(readEnabled())
}

export function disposePointAndAsk() {
  if (pictures) fs.rmSync(pictures, { recursive: true, force: true })
}
