// The service the backend asks whether a team may use a feature (NUPHOS_ENTITLEMENTS_URL):
// this one refuses, as for a team without a subscription.
import { createServer } from 'node:http'

import type { AddressInfo } from 'node:net'

/** Starts it on a free port; the backend's environment to ask it. */
export async function startEntitlementsStub(): Promise<Record<string, string>> {
  const server = createServer((_, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        allowed: false,
        code: 'subscription_required',
        message: 'Voice input is included with a subscription.',
      }),
    )
  })

  await new Promise<void>((done) => {
    server.listen(0, '127.0.0.1', done)
  })
  server.unref()

  return {
    NUPHOS_ENTITLEMENTS_URL: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
  }
}
