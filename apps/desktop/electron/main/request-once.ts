import { STATUS_CODES } from 'node:http'
import { Readable } from 'node:stream'

type OneRequest = {
  method: string
  headers: Record<string, string>
  body?: string
  signal: AbortSignal
}

/** What is used of Electron's `net`; the backend checks this file without Electron's types. */
export type Requester = {
  request: (options: {
    url: string
    method: string
    headers: Record<string, string>
    redirect: 'manual'
  }) => {
    on: {
      (event: 'redirect', on: (status: number, method: string, location: string) => void): unknown
      (
        event: 'response',
        on: (answer: { statusCode: number; statusMessage: string }) => void,
      ): unknown
      (event: 'error', on: (error: Error) => void): unknown
    }
    write: (chunk: string) => void
    end: () => unknown
    abort: () => void
  }
}

let chromium: Requester | undefined

/** Sends these requests through Chromium from here on. */
export function requestThrough(net: Requester): void {
  chromium = net
}

/** One request through Chromium that answers with a 3xx itself. */
export function requestOnce(
  net: Requester,
  url: string,
  { method, headers, body, signal }: OneRequest,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, method, headers, redirect: 'manual' })
    // Response takes fewer statuses and reasons than Chromium passes on. Thrown in an event, that
    // would reach the whole app and leave this request waiting.
    const answer = (build: () => Response) => {
      try {
        resolve(build())
      } catch (error) {
        request.abort()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }

    // Not followed in this event, Chromium cancels the request.
    request.on('redirect', (status, _method, location) =>
      answer(
        () =>
          new Response(null, { status, statusText: STATUS_CODES[status], headers: { location } }),
      ),
    )
    request.on('response', (response) => {
      const { statusCode: status, statusMessage: statusText } = response
      const empty = [204, 205, 304].includes(status)
      const stream = Readable.toWeb(response as unknown as Readable) as ReadableStream

      answer(() => new Response(empty ? null : stream, { status, statusText }))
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
