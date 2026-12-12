// Test-only: the connection fact `clientIp` reads when CLIENT_IP_SOURCE is
// `socket`. A real Bun server reports the peer for every connection;
// `app.request()` in a test has no server at all, so a test that needs an IP
// hands one over — as `app.request`'s third argument, or on a fake context when
// it calls the resolver directly.

import { config } from '@/config'

import type { ClientIpSource } from '@/config/core'
import type { Context } from 'hono'

/** The env `app.request(path, init, env)` needs for `getConnInfo` to see `peer`. */
export function peerEnv(peer: string) {
  return { server: { requestIP: () => ({ address: peer, family: 'IPv4', port: 4000 }) } }
}

/**
 * Run `fn` with the client IP read from `source`, then put the deployment's own
 * setting back. A test that is about what happens to a forwarded address has to
 * say which deployment it is standing in for: under the default `socket` every
 * header is ignored.
 */
export async function withClientIpSource<T>(
  source: ClientIpSource,
  fn: () => T | Promise<T>,
): Promise<T> {
  const previous = config.clientIpSource

  config.clientIpSource = source
  try {
    return await fn()
  } finally {
    // eslint-disable-next-line require-atomic-updates -- a test-local override, restored in order
    config.clientIpSource = previous
  }
}

/** Hosted Nuphos runs with `CLIENT_IP_SOURCE=cloudflare`, and only there do its paths run. */
export function withCloudflareClientIp<T>(fn: () => T | Promise<T>): Promise<T> {
  return withClientIpSource({ kind: 'cloudflare' }, fn)
}

/** A request as the resolver sees one: `values` are its headers, `peer` its connection. */
export function contextWithPeer(values: Record<string, string> = {}, peer?: string): Context {
  const headers = new Map(
    Object.entries(values).map(([name, value]) => [name.toLowerCase(), value]),
  )

  return {
    req: {
      header: (name: string) => headers.get(name.toLowerCase()),
      raw: new Request('http://localhost/'),
    },
    env: peer ? peerEnv(peer) : {},
  } as unknown as Context
}
