import { STATUS_CODES } from 'node:http'
import { Readable } from 'node:stream'

type Headerish = Record<string, string | string[]>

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
      (
        event: 'redirect',
        on: (status: number, method: string, location: string, headers: Headerish) => void,
      ): unknown
      (
        event: 'response',
        on: (answer: { statusCode: number; statusMessage: string; headers: Headerish }) => void,
      ): unknown
      (event: 'error', on: (error: Error) => void): unknown
    }
    write: (chunk: string) => void
    end: () => unknown
    abort: () => void
  }
}

let chromium: Requester | undefined

/** What Chromium decodes, leaving the headers that describe the encoded body. */
const DECODED = /^\s*(?:(?:x-)?gzip|deflate|br|zstd)\s*$/iu

function answerHeaders(received: Headerish): Headers {
  const headers = new Headers()

  for (const [name, value] of Object.entries(received)) {
    for (const one of [value].flat()) {
      try {
        headers.append(name, one)
      } catch {
        // Bytes Headers cannot hold: leave that one out rather than fail the request.
      }
    }
  }
  if (
    headers
      .get('content-encoding')
      ?.split(',')
      .every((coding) => DECODED.test(coding))
  ) {
    headers.delete('content-encoding')
    headers.delete('content-length')
  }

  return headers
}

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
    signal.throwIfAborted()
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
    request.on('redirect', (status, _method, location, received) =>
      answer(() => {
        const headers = answerHeaders(received)

        // A redirect is handed on with no body, and with where it leads resolved.
        headers.delete('content-encoding')
        headers.delete('content-length')
        headers.set('location', location)

        return new Response(null, { status, statusText: STATUS_CODES[status], headers })
      }),
    )
    request.on('response', (response) => {
      const { statusCode: status, statusMessage: statusText } = response
      const empty = [204, 205, 304].includes(status)
      const stream = Readable.toWeb(response as unknown as Readable) as unknown as ReadableStream

      const headers = answerHeaders(response.headers)

      answer(() => new Response(empty ? null : stream, { status, statusText, headers }))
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
