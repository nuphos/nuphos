// The two macOS grants this Mac's own screen needs (mac-screen-host.swift): Screen Recording
// to show it and Accessibility to send input. Onboarding asks for them before anyone opens
// the screen, so a Mac that looks connected also takes clicks and keys (#2947). The host
// still checks them itself; this only reads and asks.

import { shell, systemPreferences } from 'electron'

export type MacPermission = 'screen' | 'accessibility'

/** Whether Nuphos holds each grant; null off macOS, where neither applies. */
export type MacPermissions = Record<MacPermission, boolean> | null

const PANES: Record<MacPermission, string> = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
}

export function readMacPermissions(): MacPermissions {
  if (process.platform !== 'darwin') return null

  return {
    screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
  }
}

/** Opens the grant's list in System Settings, where the person turns Nuphos on. */
export async function askMacPermission(permission: MacPermission): Promise<void> {
  if (process.platform !== 'darwin') return
  await shell.openExternal(PANES[permission])
}
