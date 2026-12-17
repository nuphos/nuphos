import { findBrowser } from './cli-chromium.ts'
import { desktopStatus, openDesktop, withDesktopRequests } from './desktop-pool.ts'
import { rtcPeers } from './rtc-peer.ts'
import { VncStream } from './vnc-stream.ts'

import type { Instances } from './app-update-request.ts'
import type { LocalRuntimeTunnelStatus } from './tunnel-protocol.ts'

/** What the tunnel gets from a Linux computer's desktop pool: opening, viewing, and the status. */
export function poolDesktops(
  pool: string,
  wrapper: string,
  dataDir: string,
  status: () => LocalRuntimeTunnelStatus,
  instances?: Instances,
) {
  const rtc = rtcPeers(dataDir, findBrowser())

  return {
    instances: withDesktopRequests((sessionId) => openDesktop(wrapper, pool, sessionId), instances),
    connectVnc: () => new VncStream(pool, undefined, undefined, undefined, rtc),
    status: () => ({ ...status(), ...desktopStatus(wrapper, pool, rtc !== undefined) }),
  }
}
