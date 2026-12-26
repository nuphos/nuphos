import { requestThrough } from './request-once.ts'

import type { Net } from 'electron'

let ownFetch: typeof fetch | undefined

/** Node's own fetch, for reading a 3xx itself: net.fetch rejects `redirect: 'manual'`. */
export const nodeFetch: typeof fetch = (input, init) => (ownFetch ?? globalThis.fetch)(input, init)

/**
 * Send every main-process request through Chromium's network stack, the one
 * the window itself uses. Node's own fetch ignores the system proxy and gives
 * up on connects Chromium completes, so on VPNs and slow networks each backend
 * call timed out and retried for ~30s while the window was online. Call after
 * app ready: net.fetch is unavailable before it.
 */
export function routeFetchThroughChromium(net: Net): void {
  ownFetch = globalThis.fetch
  requestThrough(net)
  globalThis.fetch = (input, init) => net.fetch(input instanceof URL ? input.href : input, init)
}
