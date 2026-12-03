import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { api } from '../api'
import { parseAtlasError } from '../api/errors'
import { useLocalRuntimeState } from '../hooks/useLocalRuntimeState'
import { useWorkspaceTab } from '../hooks/useWorkspaceTab'
import { t } from '../i18n'
import { isOwnScreen } from '../lib/ownScreen'
import {
  desktopTabSession,
  sessionDesktopDevice,
  sessionDesktopTitle,
  subscribeSessionDesktops,
} from '../lib/sessionDesktops'

import { DesktopFrame } from './DesktopFrame'
import { useLiveDesktop } from './useLiveDesktop'

/** A Box pauses the agent's input tools while the owner holds its display; a computer's own screen (:0) does not. */
const holdingStatus = (display: number) =>
  display === 0
    ? t('You have this computer’s screen; Nuphos can still use it too.')
    : t('You have the desktop; Nuphos’s input tools wait until you hand it back.')

/**
 * A conversation's desktop on its Box, which all of them share, watched over the Box's tunnel;
 * `display` is the X display number, or 0 for a Mac's own screen, which
 * Nuphos serves itself with no Mac account. View-only until the owner takes it over:
 * the backend drops the viewer's input until then, and taking over also makes
 * the agent's input tools on that desktop wait. A dropped stream reconnects,
 * as the viewer again: the host hands the desktop back when a stream closes.
 * The screen this window is on is not streamed, or it would mirror itself without end.
 */
export function SessionDesktopView({
  teamId,
  display,
  sessionId,
  deviceId,
  switcher,
}: {
  teamId: string
  display: number
  /** Another of the viewer's conversations on the Box; else the one whose tab this is. */
  sessionId?: string
  /** The machine the display is on; else what the session's snapshot says. */
  deviceId?: string
  switcher?: React.ReactNode
}) {
  const { tabId } = useWorkspaceTab()
  // From the tab, not the chat on screen: a dock keeps other sessions' desktop tabs mounted.
  const conversationId = sessionId ?? desktopTabSession(tabId)
  const device = useSyncExternalStore(subscribeSessionDesktops, () =>
    conversationId ? sessionDesktopDevice(conversationId, display) : undefined,
  )
  const own = isOwnScreen(useLocalRuntimeState()?.machineDeviceIds, {
    deviceId: deviceId ?? device,
    display,
  })
  const { host, phase, holding, hold, retry } = useLiveDesktop(own ? undefined : tabId, {
    teamId,
    sessionId: conversationId,
    display,
  })
  const title = useSyncExternalStore(subscribeSessionDesktops, () =>
    conversationId ? sessionDesktopTitle(conversationId, display) : undefined,
  )

  return (
    <DesktopFrame
      title={title ?? t('Desktop :{display}', { display: String(display) })}
      phase={conversationId ? phase : { kind: 'connecting' }}
      notice={own ? t('This is this computer’s own screen, so it is not shown here.') : undefined}
      status={
        !conversationId
          ? t('Select a runtime to see its desktop.')
          : own || phase.kind !== 'connected'
            ? undefined
            : holding
              ? holdingStatus(display)
              : t('Watching the runtime’s desktop.')
      }
      action={
        <button
          type="button"
          onClick={() => hold(!holding)}
          className="rounded border border-line-control px-2 py-0.5 text-main hover:bg-state-hover"
        >
          {holding ? t('Hand back') : t('Take over')}
        </button>
      }
      switcher={switcher}
      onRetry={retry}
      host={host}
    />
  )
}

/**
 * A Box's own desktop, for its owner: its host opens one on request, as any of their
 * computers does (runtime-desktop.ts), and it is watched like a conversation's. Without
 * the host's runtime id there is nothing to open: the Box is away, or it is not theirs.
 */
export function BoxDesktopView({
  teamId,
  runtimeId,
  deviceId,
  switcher,
}: {
  teamId: string
  /** The computer whose desktop this is. */
  deviceId?: string
  /** Undefined until the device list has loaded; null when it offers none. */
  runtimeId: string | null | undefined
  switcher?: React.ReactNode
}) {
  const host = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [opened, setOpened] = useState<{ key: string; display?: number; error?: string }>()
  const sessionId = runtimeId ? `runtime/${runtimeId}` : undefined
  const key = `${sessionId ?? ''}#${String(attempt)}`
  const current = opened?.key === key ? opened : undefined

  useEffect(() => {
    if (!sessionId) return
    api.openSessionDesktop(teamId, sessionId).then(
      ({ display }) => setOpened({ key, display }),
      (error: unknown) => setOpened({ key, error: parseAtlasError(error).message }),
    )
  }, [teamId, sessionId, key])

  if (sessionId && current?.display !== undefined)
    return (
      <SessionDesktopView
        teamId={teamId}
        display={current.display}
        sessionId={sessionId}
        deviceId={deviceId}
        switcher={switcher}
      />
    )
  const message = runtimeId === null ? t('Computer is offline.') : current?.error

  return (
    <DesktopFrame
      title={t('Desktop')}
      phase={message ? { kind: 'stopped', reason: 'offline', message } : { kind: 'connecting' }}
      switcher={switcher}
      onRetry={() => setAttempt((n) => n + 1)}
      host={host}
    />
  )
}
