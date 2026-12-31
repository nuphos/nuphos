import { createHmac } from 'node:crypto'

import type { WebrtcConfig } from '@/config/webrtc'

export type IceServer = { urls: string[]; username?: string; credential?: string }

/**
 * The STUN and TURN servers one viewer's stream may use; none when the deployment sets none.
 * A TURN credential is the TURN REST scheme (coturn `use-auth-secret`): a name that carries
 * its expiry, and the HMAC of it, so the server checks it without asking us.
 */
export function iceServers(viewer: string, cfg: WebrtcConfig, now = Date.now()): IceServer[] {
  const servers: IceServer[] = []

  if (cfg.stunUrls.length) servers.push({ urls: cfg.stunUrls })
  if (cfg.turnUrls.length && cfg.turnSecret) {
    const username = `${String(Math.floor(now / 1000) + cfg.turnTtlSeconds)}:${viewer}`
    const credential = createHmac('sha1', cfg.turnSecret).update(username).digest('base64')

    servers.push({ urls: cfg.turnUrls, username, credential })
  }

  return servers
}

/** What a viewer and a computer say to each other to set up WebRTC; the backend only passes it on. */
const SIGNALS = new Set(['offer', 'answer', 'candidate', 'bye'])

export const isSignal = (kind: string | undefined): boolean => SIGNALS.has(kind ?? '')

export const signalKind = (data: string): string | undefined => {
  try {
    return (JSON.parse(data) as { rtc?: { kind?: string } }).rtc?.kind
  } catch {
    return undefined
  }
}
