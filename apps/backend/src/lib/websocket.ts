import { websocket as handler } from 'hono/bun'

/**
 * Bun pings a quiet WebSocket 16 s before `idleTimeout`. Its default of 120 s is too late for a
 * proxy that ends a connection after 60 quiet seconds, as nginx does by default.
 */
export const websocket = { ...handler, idleTimeout: 60 }
