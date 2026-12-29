import { isIP } from 'node:net'

import { getConnInfo } from 'hono/bun'

import { config } from '@/config'
import { logEvent } from '@/lib/observability'
import { redactPath } from '@/otel/url'

import type { ClientIpSource } from '@/config/core'
import type { Context } from 'hono'

// An unresolved client IP is how a misconfiguration looks from the inside: a
// hop count that does not match the proxies in front, or a header nobody sets.
// It is not an error per request — the routes have an `'unknown'` fallback — but
// it silently puts every caller in one bucket, so it is worth one line. Once per
// process: a per-request line would bury the one an operator needs to read.
let reportedUnresolvedClientIp = false

function reportUnresolvedClientIp(c: Context, source: ClientIpSource): void {
  // Tests call the resolver with contexts that have no peer on purpose.
  if (reportedUnresolvedClientIp || config.nodeEnv === 'test') return
  reportedUnresolvedClientIp = true
  logEvent('warn', 'http.client_ip.unresolved', {
    source: source.kind === 'forwarded' ? `forwarded:${String(source.hops)}` : source.kind,
    path: redactPath(c.req.path),
  })
}

/** The TCP peer's address, when the runtime exposes one. */
function peerAddress(c: Context): string | undefined {
  try {
    const address = getConnInfo(c).remote.address

    return address && isIP(address) !== 0 ? address : undefined
  } catch {
    // No server to ask: `app.request()` in tests, or any adapter handed no
    // second fetch argument. There is no peer to read, so there is no IP —
    // never a header the caller wrote.
    return undefined
  }
}

/** A forwarding header, but only when what it carries is an actual address. */
function headerAddress(c: Context, name: string): string | undefined {
  const value = c.req.header(name)?.trim()

  return value && isIP(value) !== 0 ? value : undefined
}

/**
 * The client IP, from wherever this deployment says it is trustworthy
 * (`CLIENT_IP_SOURCE`, via `config.clientIpSource`). Not from the headers by
 * default: a caller that can reach the backend directly writes those itself, and
 * an IP it picks is a fresh rate-limit bucket it hands to itself.
 */
export function clientIp(
  c: Context,
  source: ClientIpSource = config.clientIpSource,
): string | undefined {
  const ip = resolveClientIp(c, source)

  if (!ip) reportUnresolvedClientIp(c, source)

  return ip
}

function resolveClientIp(c: Context, source: ClientIpSource): string | undefined {
  if (source.kind === 'socket') return peerAddress(c)
  if (source.kind === 'cloudflare') return headerAddress(c, 'CF-Connecting-IP')

  // forwarded:<N> — N proxies in front, each appending one entry, so the client
  // is the Nth address from the right. Anything left of it is text the caller
  // prepended, and is ignored by construction.
  const chain = (c.req.header('X-Forwarded-For') ?? '')
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean)
  const hop = chain[chain.length - source.hops]

  return hop && isIP(hop) !== 0 ? hop : undefined
}

export type RequestOrigin = { ip: string; city?: string; country?: string }

const CITY = /^[\p{L}\p{M} .'-]{1,40}$/u
const COUNTRY = /^[A-Z]{2}$/

/**
 * Where a request came from, with city and country only when the deployment
 * trusts Cloudflare's visitor location headers — those are Cloudflare's own, so
 * under any other source they are more text the caller wrote.
 */
export function requestOrigin(
  c: Context,
  source: ClientIpSource = config.clientIpSource,
): RequestOrigin | undefined {
  const ip = clientIp(c, source)

  if (!ip) return undefined
  if (source.kind !== 'cloudflare') return { ip }

  // Cloudflare sends the city as UTF-8 bytes, but header values are read as latin1.
  const city = Buffer.from(c.req.header('CF-IPCity') ?? '', 'latin1')
    .toString('utf8')
    .trim()
  const country = c.req.header('CF-IPCountry')?.trim()

  // Shape-checked, since they end up in emails: a place name, an ISO code.
  return {
    ip,
    ...(city && CITY.test(city) ? { city } : {}),
    // XX: unknown; T1: Tor.
    ...(country && COUNTRY.test(country) && country !== 'XX' && country !== 'T1'
      ? { country }
      : {}),
  }
}

/** Who is signing in from where: the request's origin plus the app that sent it. */
export type SignInSource = Partial<RequestOrigin> & { client?: string; userAgent?: string }

/**
 * The IP and place come only from Cloudflare, and only when the deployment says
 * Cloudflare is what sets the client IP: behind it (hosted Nuphos only accepts
 * Cloudflare, via Authenticated Origin Pulls) CF-Connecting-IP is the real
 * client. X-Forwarded-For is whatever the caller sends, and the new sign-in
 * alert trusts this IP, so under any other source the IP is unknown.
 */
export function signInSource(
  c: Context,
  source: ClientIpSource = config.clientIpSource,
): SignInSource {
  const client = c.req.header('x-atlas-client')?.trim()
  const userAgent = c.req.header('User-Agent')?.trim()

  return {
    ...(source.kind === 'cloudflare' ? (requestOrigin(c, source) ?? {}) : {}),
    ...(client ? { client } : {}),
    ...(userAgent ? { userAgent } : {}),
  }
}

// A Map, so a client like `constructor/1` cannot reach Object.prototype.
const APPS = new Map([
  ['nuphos-desktop', 'Nuphos Desktop'],
  ['nuphos-ios', 'Nuphos for iOS'],
  ['nuphos-android', 'Nuphos for Android'],
  ['nuphos-cli', 'Nuphos CLI'],
])
const BROWSERS: [RegExp, string][] = [
  [/Edg\//, 'Edge'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
]
const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPad/, 'iOS'],
  [/Android/, 'Android'],
  [/Macintosh|Mac OS X/, 'macOS'],
  [/Windows/, 'Windows'],
  [/Linux/, 'Linux'],
]

/**
 * A device name safe to put in an email. Both headers are whatever the caller
 * sends, so none of their text is echoed, not even an app's version: a known
 * app name, a browser and system picked from a fixed list, or "Unknown device".
 */
export function signInDevice(source: SignInSource): string {
  const app = APPS.get(source.client?.split('/')[0] ?? '')

  if (app) return app
  const ua = source.userAgent ?? ''
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1]
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1]

  if (browser && system) return `${browser} on ${system}`

  return browser ?? (system ? `A browser on ${system}` : 'Unknown device')
}

/** City and country as Cloudflare guessed them from the IP; only a hint. */
export function signInPlace(source: SignInSource): string | undefined {
  return [source.city, source.country].filter(Boolean).join(', ') || undefined
}

const CLIENTS = new Map([
  ['nuphos-desktop', 'desktop'],
  ['nuphos-ios', 'ios'],
  ['nuphos-android', 'android'],
  ['nuphos-cli', 'cli'],
])

/** Which app sent a request: one of ours by its header, else a browser (the web app) or the API. */
export function requestClient(header: (name: string) => string | undefined): string {
  const app = CLIENTS.get(header('x-atlas-client')?.split('/')[0]?.trim() ?? '')

  if (app) return app

  return (header('User-Agent') ?? '').startsWith('Mozilla/') ? 'web' : 'api'
}
