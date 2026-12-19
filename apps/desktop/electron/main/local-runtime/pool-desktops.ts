import { desktopStatus, openDesktop, withDesktopRequests } from './desktop-pool.ts'
import { VncStream } from './vnc-stream.ts'

import type { Instances } from './app-update-request.ts'
import type { LocalRuntimeTunnelStatus } from './tunnel-protocol.ts'
import type { Peer } from './vnc-stream.ts'

/**
 * What the tunnel gets from a Linux computer's desktop pool: opening, viewing, and the status.
 * `rtc` gives the WebRTC peers its screens are offered by, while there are any (rtc-host.ts).
 */
export function poolDesktops(
  pool: string,
  wrapper: string,
  status: () => LocalRuntimeTunnelStatus,
  rtc: () => (() => Peer) | undefined,
  instances?: Instances,
) {
  return {
    instances: withDesktopRequests((sessionId) => openDesktop(wrapper, pool, sessionId), instances),
    connectVnc: () => new VncStream(pool, undefined, undefined, undefined, rtc()),
    status: () => ({ ...status(), ...desktopStatus(wrapper, pool, rtc() !== undefined) }),
  }
}
