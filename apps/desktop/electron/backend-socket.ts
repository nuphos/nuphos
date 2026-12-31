import { subscribe } from 'node:diagnostics_channel'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { unescape } from 'node:querystring'

import { ProxyAgent, Socks5ProxyAgent } from 'undici'

import { captureMain } from './analytics.ts'

import type { Socket } from 'node:net'
import type { Dispatcher } from 'undici'

type DialFailure = {
  host: string
  /** `ECONNREFUSED`, `UND_ERR_CONNECT_TIMEOUT`, …, or `handshake_rejected` when the server answered without upgrading. */
  code: string
}

// The WebSocket error event carries no cause; undici reports it on this channel.
const connectErrors = new Map<string, string>()

subscribe('undici:client:connectError', (message) => {
  const { connectParams, error } = message as {
    connectParams: { hostname: string }
    error: NodeJS.ErrnoException
  }

  connectErrors.set(connectParams.hostname, error.code ?? error.name)
})

// Nor does it carry the status of a handshake the server answered without upgrading, or its reason.
const refusals = new Map<string, { status: number; reason?: string } | undefined>()

subscribe('undici:request:headers', (message) => {
  const { request, response } = message as {
    request: { origin: string; path: string }
    response: { statusCode: number; headers: Buffer[] }
  }
  const dialed = new URL(request.origin).host + request.path

  if (!refusals.has(dialed)) return
  // Names and values take turns.
  const headers = response.headers.map(String)
  const named = headers.findIndex(
    (name, at) => at % 2 === 0 && name.toLowerCase() === 'x-nuphos-refusal',
  )

  refusals.set(dialed, {
    status: response.statusCode,
    ...(named >= 0 && { reason: unescape(headers[named + 1] ?? '') }),
  })
})

// Nor the bytes of a message still arriving, which only the connection under it counts.
const connections = new Map<string, { socket?: Socket }>()

subscribe('undici:client:sendHeaders', (message) => {
  const { request, socket } = message as {
    request: { origin: string; path: string }
    socket: Socket
  }
  const dialed = new URL(request.origin).host + request.path
  const connection = connections.get(dialed)

  if (!connection) return
  connections.delete(dialed)
  connection.socket = socket
})

/**
 * Failures reported since a dial last opened. Several sockets share this, and a dial that
 * cannot connect moves to the next proxy entry, so two failures can take turns.
 */
const reportedFailures = new Set<string>()

/**
 * Chromium's proxy for a URL, as a PAC result such as `PROXY 127.0.0.1:7890; DIRECT`.
 * Node's WebSocket ignores the system proxy, so without this the tunnel dialed
 * around a VPN the window used, and on networks that only work through it the
 * computer kept dropping offline while chat worked.
 */
let resolveProxy: ((url: string) => Promise<string>) | undefined
/** The last proxy Chromium gave for each host; a dial uses it and asks again for the next one. */
const proxyRules = new Map<string, string>()
/** Which entry of that host's PAC result the next dial uses; a dial that cannot connect moves on. */
const proxyTries = new Map<string, number>()
/** One agent per proxy, kept open: a tunnel still on it must not be cut when the rule changes. */
const proxyAgents = new Map<string, Dispatcher | undefined>()

/** The URL of an HTTP proxy in a PAC result; SOCKS and `DIRECT` have none. */
function httpProxyUrl(entry: string): string | undefined {
  const [scheme, hostPort] = entry.split(' ')

  if (scheme === 'PROXY') return `http://${hostPort}`
  if (scheme === 'HTTPS') return `https://${hostPort}`

  return undefined
}

function agentFor(entry: string): Dispatcher | undefined {
  const url = httpProxyUrl(entry)

  if (url) return new ProxyAgent(url)
  if (entry.startsWith('SOCKS5 ')) return new Socks5ProxyAgent(`socks5://${entry.slice(7)}`)

  return undefined
}

/** Where the proxy the last dial opened through is kept, and what it holds. */
let proxyFile: string | undefined
let keptProxy: string | undefined

/**
 * Keeps the HTTP proxy that reaches the backend in `file`, empty when there is none. The MCP
 * bridge runs in a process of its own that cannot ask Chromium, and reads it for each session.
 */
export function keepBackendProxyIn(file: string): void {
  proxyFile = file
  keptProxy = undefined
}

/** Tells a runtime this app starts where that file is; the proxy itself stays out of its environment. */
export function backendProxyEnv(): Record<string, string> {
  return proxyFile ? { NUPHOS_BACKEND_PROXY_FILE: proxyFile } : {}
}

function keepProxy(entry: string): void {
  const url = httpProxyUrl(entry) ?? ''

  if (!proxyFile || keptProxy === url) return
  try {
    mkdirSync(path.dirname(proxyFile), { recursive: true })
    writeFileSync(`${proxyFile}.tmp`, url, { mode: 0o600 })
    renameSync(`${proxyFile}.tmp`, proxyFile)
    keptProxy = url
  } catch (error) {
    // The socket is up either way; the next one that opens tries again.
    console.warn('[backend-socket] could not keep the proxy', error)
  }
}

/** The entries of a PAC result that can be dialed, in order; SOCKS4, which undici lacks, is skipped. */
function proxyEntries(rule: string): string[] {
  const entries = rule
    .split(';')
    .map((entry) => entry.trim().replace(/\s+/gu, ' '))
    .filter((entry) => entry === 'DIRECT' || /^(PROXY|HTTPS|SOCKS5) \S+$/u.test(entry))

  return entries.length > 0 ? entries : ['DIRECT']
}

/** A PAC entry as a dispatcher; `DIRECT` has none. */
function proxyAgent(entry: string): Dispatcher | undefined {
  if (!proxyAgents.has(entry)) proxyAgents.set(entry, agentFor(entry))

  return proxyAgents.get(entry)
}

/** Looks up the proxy for `url` again, so the next dial follows a VPN switched on or off. */
async function refreshBackendProxy(url: URL | string): Promise<void> {
  if (!resolveProxy) return
  const target = new URL(String(url).replace(/^ws/u, 'http'))

  const rule = await resolveProxy(target.href).catch(() => 'DIRECT')

  // A new answer starts again from its first entry.
  if (proxyRules.get(target.host) !== rule) proxyTries.delete(target.host)
  proxyRules.set(target.host, rule)
}

type ProxySession = {
  resolveProxy: (url: string) => Promise<string>
  forceReloadProxyConfig: () => Promise<void>
}

/**
 * Dials backend WebSockets through `session`'s proxy from now on. Resolves once the proxy
 * for `api` is known, so the tunnel's first dial can wait for it: Chromium answers DIRECT
 * until its proxy config has loaded. A PAC script that never answers must not keep the
 * computer offline, so it resolves after `waitMs` regardless.
 */
export function routeBackendSocketsThroughSystemProxy(
  session: ProxySession,
  api: string,
  waitMs = 3000,
): Promise<void> {
  resolveProxy = (url) => session.resolveProxy(url)
  const known = session
    .forceReloadProxyConfig()
    .catch(() => undefined)
    .then(() => refreshBackendProxy(api))

  return Promise.race([known, new Promise<void>((resolve) => setTimeout(resolve, waitMs))])
}

/**
 * The one way this app opens a WebSocket to its backend. `url` may be http(s) or ws(s).
 * `onRefused` gets the status the server answered with instead of upgrading, and the reason if it gave one.
 * `bytesReceived` counts what has arrived on the connection, parts of an unfinished message included.
 */
export function dialBackend(
  url: URL | string,
  headers: Record<string, string>,
  onRefused?: (status: number, reason?: string) => void,
): WebSocket & { bytesReceived: () => number | undefined } {
  const target = new URL(String(url).replace(/^http/u, 'ws'))
  const dialed = target.host + target.pathname + target.search

  connectErrors.delete(target.hostname)
  refusals.set(dialed, undefined)
  const connection: { socket?: Socket } = {}

  connections.set(dialed, connection)
  const entries = proxyEntries(proxyRules.get(target.host) ?? 'DIRECT')
  const tried = (proxyTries.get(target.host) ?? 0) % entries.length
  const entry = entries[tried] ?? 'DIRECT'
  const dispatcher = proxyAgent(entry)
  // undici's own Dispatcher type and the copy bundled with @types/node differ only in typings.
  const init = (dispatcher ? { headers, dispatcher } : { headers }) as unknown as WebSocketInit
  const socket = new WebSocket(target, init)

  void refreshBackendProxy(target)
  let opened = false

  socket.addEventListener('open', () => {
    opened = true
    reportedFailures.clear()
    refusals.delete(dialed)
    keepProxy(entry)
  })
  socket.addEventListener('error', () => {
    if (opened) return
    const refusal = refusals.get(dialed)

    refusals.delete(dialed)
    // A dial that failed before sending its headers still holds its entry.
    if (connections.get(dialed) === connection) connections.delete(dialed)
    if (refusal) onRefused?.(refusal.status, refusal.reason)
    // No answer from the backend: this proxy may be the one that is down, so the next dial
    // uses the next entry. A backend that answered was reached, and the proxy stays.
    else proxyTries.set(target.host, tried + 1)
    const failure: DialFailure = {
      host: target.host,
      code: connectErrors.get(target.hostname) ?? 'handshake_rejected',
    }
    const signature = JSON.stringify(failure)

    // A tunnel redials every few seconds; report each distinct failure once until a dial succeeds.
    if (reportedFailures.has(signature)) return
    reportedFailures.add(signature)
    console.warn('[backend-socket] dial failed', failure)
    captureMain('backend_socket_dial_failed', { ...failure, $process_person_profile: false })
  })

  return Object.assign(socket, { bytesReceived: () => connection.socket?.bytesRead })
}
