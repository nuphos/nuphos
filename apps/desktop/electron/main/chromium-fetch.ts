import { STATUS_CODES } from 'node:http'
import { Readable } from 'node:stream'

import type { Net } from 'electron'

let ownFetch: typeof fetch | undefined
let chromium: Net | undefined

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
  chromium = net
  globalThis.fetch = (input, init) => net.fetch(input instanceof URL ? input.href : input, init)
}

type OneRequest = {
  method: string
  headers: Record<string, string>
  body?: string
  signal: AbortSignal
}

/** One request through Chromium that answers with a 3xx itself. */
export function requestOnce(
  net: Pick<Net, 'request'>,
  url: string,
  { method, headers, body, signal }: OneRequest,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, method, headers, redirect: 'manual' })

    // Not followed in this event, Chromium cancels the request.
    request.on('redirect', (status, _method, location) =>
      resolve(
        new Response(null, { status, statusText: STATUS_CODES[status], headers: { location } }),
      ),
    )
    request.on('response', (response) => {
      const { statusCode: status, statusMessage: statusText } = response
      const empty = [204, 205, 304].includes(status)
      const stream = Readable.toWeb(response as unknown as Readable) as ReadableStream

      resolve(new Response(empty ? null : stream, { status, statusText }))
    })
    request.on('error', reject)
    signal.addEventListener(
      'abort',
      () => {
        request.abort()
        reject(new Error('The request was stopped', { cause: signal.reason }))
      },
      { once: true },
    )
    if (body) request.write(body)
    request.end()
  })
}

/**
 * One request that leaves a redirect to the caller. It goes the way every other request
 * does, system proxy included, which nodeFetch does not.
 */
export const fetchWithoutRedirect = (url: string, init: OneRequest): Promise<Response> =>
  chromium ? requestOnce(chromium, url, init) : fetch(url, { ...init, redirect: 'manual' })
