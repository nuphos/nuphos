import { expect, test } from 'bun:test'

import { websocket } from './websocket'

test('a quiet WebSocket is pinged before a proxy ends it after 60 seconds', () => {
  // Bun pings before the timeout, so one of at most 60 s keeps the connection open.
  expect(websocket.idleTimeout).toBeLessThanOrEqual(60)
})
