import { ipcRenderer } from 'electron'

import { ALLOWED_WEB_HOSTS, WEB_BASE_URL } from '../web-base-url'

import type { PointHudEvent } from '../../src/api/app-types'
import type { LoginItemState } from '../main/login-item'

// Resolved in the main process, where process.env exists, and handed to the
// renderer as plain values. Synchronous on purpose: the renderer reads the base
// URL inside link-rendering paths that cannot await.
export const appConfigApi = {
  claimFirstLaunchIntro: (): Promise<boolean> => ipcRenderer.invoke('app:claimFirstLaunchIntro'),
  appRequestNotifications: () => ipcRenderer.invoke('app:requestNotifications'),
  appOpenNotificationSettings: () => ipcRenderer.invoke('app:openNotificationSettings'),
  appMacPermissions: () => ipcRenderer.invoke('app:macPermissions'),
  appAskMacPermission: (permission: string) =>
    ipcRenderer.invoke('app:askMacPermission', permission),
  // The OS region (TW, US…), which renderer locales do not carry.
  appRegion: (): Promise<string> => ipcRenderer.invoke('app:region'),
  appRelaunch: () => ipcRenderer.invoke('app:relaunch'),
  pointState: () => ipcRenderer.invoke('point:state'),
  pointSetEnabled: (enabled: boolean) => ipcRenderer.invoke('point:setEnabled', enabled),
  pointSetShortcut: (shortcut: string) => ipcRenderer.invoke('point:setShortcut', shortcut),
  pointAskMicrophone: () => ipcRenderer.invoke('point:askMicrophone'),
  pointHudAsk: () => ipcRenderer.invoke('point:hudAsk'),
  onPointHud: (listener: (event: PointHudEvent) => void): (() => void) => {
    const handler = (_event: unknown, event: PointHudEvent) => listener(event)

    ipcRenderer.on('point:hud', handler)

    return () => ipcRenderer.off('point:hud', handler)
  },
  pointHudSend: (question: string, teamId: string, target: string) =>
    ipcRenderer.invoke('point:hudSend', question, teamId, target),
  pointHudClose: () => ipcRenderer.invoke('point:hudClose'),
  pointHudRetry: () => ipcRenderer.invoke('point:hudRetry'),
  pointHudCapturesMouse: (captures: boolean) => ipcRenderer.invoke('point:hudMouse', captures),
  pointHudOpenNuphos: (path: string | null) => ipcRenderer.invoke('point:hudOpenNuphos', path),
  pointHudOpenMicrophoneSettings: () => ipcRenderer.invoke('point:hudMicrophoneSettings'),
  authAIConsent: () => ipcRenderer.invoke('auth:aiConsent'),
  authSetAIConsent: (accepted: boolean) => ipcRenderer.invoke('auth:setAIConsent', accepted),
  // "Send crash reports and usage data" (main process owns the setting).
  sendDiagnostics: (): boolean => ipcRenderer.sendSync('diagnostics:enabled') === true,
  // Whether usage data is sent: the setting is on and the backend is Nuphos Cloud.
  sendUsageData: (): boolean => ipcRenderer.sendSync('diagnostics:usage') === true,
  setSendDiagnostics: (send: boolean): Promise<boolean> =>
    ipcRenderer.invoke('diagnostics:set', send),
  onSendUsageDataChanged: (listener: (send: boolean) => void): (() => void) => {
    const handler = (_event: unknown, send: boolean) => listener(send)

    ipcRenderer.on('diagnostics:changed', handler)

    return () => ipcRenderer.off('diagnostics:changed', handler)
  },
  appGetAppIcon: (): Promise<string> => ipcRenderer.invoke('app:getAppIcon'),
  appSetAppIcon: (icon: string): Promise<void> => ipcRenderer.invoke('app:setAppIcon', icon),
  appSetDockBadge: (count: number): Promise<void> => ipcRenderer.invoke('app:setDockBadge', count),
  appGetLoginItem: (): Promise<LoginItemState> => ipcRenderer.invoke('app:getLoginItem'),
  appSetLoginItem: (openAtLogin: boolean): Promise<LoginItemState> =>
    ipcRenderer.invoke('app:setLoginItem', openAtLogin),
  webBaseUrl: WEB_BASE_URL,
  allowedWebHosts: [...ALLOWED_WEB_HOSTS],
}
