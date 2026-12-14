import { createRequire } from 'node:module'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { k8sLib } from './lib.ts'

import type * as k8s from '@kubernetes/client-node'
import type * as Undici from 'undici'

// client-node 2's `Log.log` cannot follow a quiet container safely, so this
// opens the same request itself:
// - its undici client ends a response body after 300 s without data, while a
//   followed container may be silent for hours;
// - it pipes the body without an error handler, so that timeout, a dropped
//   connection, or our own abort throws an uncaught exception in the main
//   process.
// The request runs on client-node's own undici, the one its dispatchers come
// from, with no body timeout (as the node-fetch client in client-node 1 had),
// and every end of the body is reported to `onEnd`.

const require = createRequire(import.meta.url)
let undici: typeof Undici | undefined

function clientUndici(): typeof Undici {
  undici ??= createRequire(require.resolve('@kubernetes/client-node'))('undici') as typeof Undici

  return undici
}

type LogConfig = Pick<k8s.KubeConfig, 'getCurrentCluster' | 'applySecurityAuthentication'>

/** The dispatcher the request would use, with response bodies allowed to stay silent. */
export function withoutBodyTimeout(dispatcher: Undici.Dispatcher | undefined): Undici.Dispatcher {
  return (dispatcher ?? clientUndici().getGlobalDispatcher()).compose(
    (dispatch) => (opts, handler) => dispatch({ ...opts, bodyTimeout: 0 }, handler),
  )
}

/**
 * Follows one container's log into `sink`, like `Log.log` with the same
 * options. Resolves once the server accepts the request, with the controller
 * that stops it; `onEnd` runs once when the body ends, with the error if it
 * did not end cleanly (including an abort).
 */
export async function followPodLog(
  config: LogConfig,
  {
    namespace,
    podName,
    containerName,
  }: { namespace: string; podName: string; containerName: string },
  sink: Writable,
  options: k8s.LogOptions,
  onEnd: (error?: Error) => void,
): Promise<AbortController> {
  const cluster = config.getCurrentCluster()

  if (!cluster) throw new Error('No currently active cluster')
  const url = new URL(`${cluster.server}/api/v1/namespaces/${namespace}/pods/${podName}/log`)

  url.searchParams.set('container', containerName)
  k8sLib.AddOptionsToSearchParams(options, url.searchParams)
  const ctx = new k8sLib.RequestContext(url.toString(), k8sLib.HttpMethod.GET)

  await config.applySecurityAuthentication(ctx)
  const controller = new AbortController()
  let response: Awaited<ReturnType<typeof Undici.fetch>>

  try {
    response = await clientUndici().fetch(url.toString(), {
      method: 'GET',
      headers: ctx.getHeaders(),
      dispatcher: withoutBodyTimeout(ctx.getDispatcher() as Undici.Dispatcher | undefined),
      signal: controller.signal,
    })
  } catch {
    // The same error `Log.log` reports for a request that never got an answer.
    throw new k8sLib.ApiException(500, 'Error occurred in log request', undefined, {})
  }
  const headers = Object.fromEntries(response.headers)

  if (response.status !== 200 || !response.body) {
    // Like `Log.log`: a 500 carries the API server's Status, anything else is reported by code.
    const status =
      response.status === 500
        ? ((await response.json().catch(() => ({}))) as k8s.V1Status)
        : undefined

    if (status?.code !== undefined && status.message !== undefined) {
      throw new k8sLib.ApiException(status.code, status.message, status, headers)
    }
    throw new k8sLib.ApiException(
      response.status,
      'Error occurred in log request',
      undefined,
      headers,
    )
  }
  void pipeline(Readable.fromWeb(response.body), sink).then(
    () => onEnd(),
    (error: unknown) => onEnd(error instanceof Error ? error : new Error(String(error))),
  )

  return controller
}

// A kubelet timestamp (RFC 3339 with up to nine fractional digits) in
// nanoseconds, so lines within one second still order.
function timestampNanos(timestamp: string): bigint | null {
  const m = /^([^.]+?)(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(timestamp)

  if (!m) return null
  const [, base, fraction = '', zone] = m
  const ms = Date.parse(base + zone)

  return Number.isNaN(ms) ? null : BigInt(ms) * 1_000_000n + BigInt(fraction.padEnd(9, '0'))
}

/**
 * For a stream followed again from `sinceTime: resumeAfter`: the server sends
 * that whole second again, so lines are skipped until one is newer than
 * `resumeAfter`, and every line after it is kept.
 */
export function skipReplayed(
  resumeAfter: string | undefined,
): (timestamp: string | null) => boolean {
  let replayedUntil = resumeAfter != null ? timestampNanos(resumeAfter) : null

  return (timestamp) => {
    if (replayedUntil == null) return true
    const at = timestamp != null ? timestampNanos(timestamp) : null

    if (at == null || at <= replayedUntil) return false
    replayedUntil = null

    return true
  }
}

/** A sink that hands `onText` whole lines (joined by newlines), and any unfinished last line when it closes. */
export function lineSink(onText: (text: string) => void): Writable {
  let buf = ''
  const flush = () => {
    if (!buf) return
    const text = buf

    buf = ''
    onText(text)
  }

  return new Writable({
    write(chunk, _enc, cb) {
      buf += chunk instanceof Buffer ? chunk.toString('utf8') : String(chunk)
      const nl = buf.lastIndexOf('\n')

      if (nl >= 0) {
        const complete = buf.slice(0, nl)

        buf = buf.slice(nl + 1)
        onText(complete)
      }
      cb()
    },
    final(cb) {
      flush()
      cb()
    },
    destroy(error, cb) {
      flush()
      cb(error)
    },
  })
}
