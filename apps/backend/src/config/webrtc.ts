import { boundedInt, optional, optionalList } from './env'

/**
 * WebRTC for remote desktops (#7476). A viewer and a computer connect peer to peer through
 * STUN, or through a TURN relay when a firewall blocks that. Neither list set leaves a
 * deployment on the WebSocket stream.
 */
export type WebrtcConfig = {
  stunUrls: string[]
  turnUrls: string[]
  /** The TURN server's shared secret, which signs each stream's short-lived credential. */
  turnSecret?: string
  turnTtlSeconds: number
}

export function webrtcConfig(): WebrtcConfig {
  return {
    stunUrls: optionalList('WEBRTC_STUN_URLS'),
    turnUrls: optionalList('WEBRTC_TURN_URLS'),
    turnSecret: optional('WEBRTC_TURN_SECRET'),
    turnTtlSeconds: boundedInt('WEBRTC_TURN_TTL_SECONDS', 600, { min: 60, max: 86_400 }),
  }
}
