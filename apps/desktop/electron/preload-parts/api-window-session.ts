import { ipcRenderer } from 'electron'

import type { PageZoomStep, WindowSurface } from '../../src/api/window-shell'

export const windowSessionApi = {
  takeWindowSurface: (): Promise<WindowSurface | null> =>
    ipcRenderer.invoke('window-session:take-surface'),
  openPageWindow: (url: string) => ipcRenderer.send('window:open-page', url),
  takeWindowPage: (): Promise<string | null> => ipcRenderer.invoke('window:take-page'),
  reportWindowSurface: (surface: WindowSurface) =>
    ipcRenderer.send('window-session:report-surface', surface),
  claimPageZoomKeys: (onKey: (step: PageZoomStep) => void) => {
    const handler = (_e: unknown, step: PageZoomStep) => onKey(step)

    ipcRenderer.on('app:pageZoomKey', handler)
    ipcRenderer.send('app:pageZoomKeysClaimed', true)

    return () => {
      ipcRenderer.off('app:pageZoomKey', handler)
      ipcRenderer.send('app:pageZoomKeysClaimed', false)
    }
  },
  onWindowClosing: (cb: () => void) => {
    const handler = () => cb()

    ipcRenderer.on('window:closing', handler)

    return () => ipcRenderer.off('window:closing', handler)
  },
}
