// The two macOS grants this Mac's own screen needs (mac-screen-host.swift): Screen Recording
// to show it and Accessibility to send input. Onboarding asks for them before anyone opens
// the screen, so a Mac that looks connected also takes clicks and keys (#2947). The host
// still checks them itself; this only reads and asks.

import path from 'node:path'

import { app, desktopCapturer, shell, systemPreferences } from 'electron'

import { askAccessibility } from './local-runtime/mac-screen-app.ts'

export type MacPermission = 'screen' | 'accessibility'

/** Whether Nuphos holds each grant; null off macOS, where neither applies. */
export type MacPermissions = Record<MacPermission, boolean> | null

const PANES: Record<MacPermission | 'microphone', string> = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
}

export function readMacPermissions(): MacPermissions {
  if (process.platform !== 'darwin') return null

  return {
    screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
  }
}

/**
 * Asks macOS for the grant, then opens its list in System Settings, where the person turns
 * Nuphos on. macOS lists an app only once it has asked: Accessibility through the trust
 * prompt, Screen Recording through a first capture. The microphone, which a voice call
 * needs, is asked for in place, and its list opens only once it was refused.
 */
export async function askMacPermission(permission: MacPermission | 'microphone'): Promise<void> {
  if (process.platform !== 'darwin') return
  if (permission === 'microphone') {
    if (await systemPreferences.askForMediaAccess('microphone')) return
  } else if (permission === 'accessibility') askAccessibility()
  else
    // 1x1, not 0x0: at 0x0 Electron skips the capture, so macOS would never see one.
    void desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      .catch(() => undefined)
  await shell.openExternal(PANES[permission])
}

/**
 * Selects this Nuphos.app in Finder, so it can be dragged into a System Settings list that
 * does not show it, after an update or when an old entry points somewhere else.
 */
export function revealMacApp(): void {
  if (process.platform !== 'darwin') return
  // The executable is Nuphos.app/Contents/MacOS/Nuphos.
  shell.showItemInFolder(path.resolve(app.getPath('exe'), '../../..'))
}

/** macOS applies a new Screen Recording grant only to a freshly started app. */
export function relaunchApp(): void {
  app.relaunch()
  app.quit()
}
