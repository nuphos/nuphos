import { expect, test } from 'bun:test'

import '@/lib/test/doubles/db'

// Loaded here, not imported above: CI gives a suite that loads the app this way its own process.
const { websocket } = await import('@/index-app')

test('a quiet WebSocket is pinged before a proxy ends it after 60 seconds', () => {
  // Bun pings 16 s before this timeout. 0 would turn both the timeout and the pings off.
  expect(websocket).toHaveProperty('idleTimeout', 60)
})
