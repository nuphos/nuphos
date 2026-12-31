/** The backend pings every 5s; this long without receiving anything means the socket is dead. */
export const TUNNEL_IDLE_TIMEOUT_MS = 12_000

/** A backend that says it pings faster is given proportionally less silence, never more. */
export function tunnelIdleTimeout(heartbeatMs: unknown): number {
  if (typeof heartbeatMs !== 'number' || !Number.isInteger(heartbeatMs) || heartbeatMs <= 0)
    return TUNNEL_IDLE_TIMEOUT_MS

  return Math.min(Math.max(Math.round(heartbeatMs * 2.4), 500), TUNNEL_IDLE_TIMEOUT_MS)
}
