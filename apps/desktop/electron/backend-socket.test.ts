import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect, createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'

import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

const failures: unknown[] = []

mock.module('./analytics.ts', {
  namedExports: { captureMain: (_event: string, failure: unknown) => failures.push(failure) },
})
const { backendProxyEnv, dialBackend, keepBackendProxyIn, routeBackendSocketsThroughSystemProxy } =
  await import('./backend-socket.ts')
const { RuntimeTunnelClient } = await import('./main/local-runtime/tunnel-client.ts')

/** Dials and waits for the failure, which dialBackend has already handled. */
function dial(url: string): Promise<void> {
  return new Promise((resolve) => {
    dialBackend(url, { authorization: 'Bearer t' }).addEventListener('error', () => resolve())
  })
}

test('a refused dial reports the host and the network error code, once per failure', async () => {
  const server = createServer().listen(0, '127.0.0.1')

  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo

  server.close()
  failures.length = 0

  await dial(`http://127.0.0.1:${String(port)}/agent/devices/d/runtime-tunnel`)
  await dial(`http://127.0.0.1:${String(port)}/agent/devices/d/runtime-tunnel`)

  assert.deepEqual(failures, [
    { host: `127.0.0.1:${String(port)}`, code: 'ECONNREFUSED', $process_person_profile: false },
  ])
})

test('a server that answers without upgrading reports a rejected handshake', async () => {
  const server = createServer((_req, res) => res.writeHead(401).end()).listen(0, '127.0.0.1')

  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo

  failures.length = 0
  await dial(`http://127.0.0.1:${String(port)}/x`)
  server.close()

  assert.deepEqual(failures, [
    {
      host: `127.0.0.1:${String(port)}`,
      code: 'handshake_rejected',
      $process_person_profile: false,
    },
  ])
})

test('a refused dial tells its caller the status and reason the server answered with', async () => {
  const server = createServer((_req, res) =>
    res.writeHead(409, { 'X-Nuphos-Refusal': encodeURIComponent('Not this computer’s.') }).end(),
  ).listen(0, '127.0.0.1')

  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo
  const refused: unknown[] = []

  await new Promise<void>((resolve) => {
    dialBackend(
      `http://127.0.0.1:${String(port)}/agent/devices/d/runtime-tunnel?reclaim=1`,
      { authorization: 'Bearer t' },
      (...refusal) => refused.push(refusal),
    ).addEventListener('error', () => resolve())
  })
  server.close()

  assert.deepEqual(refused, [[409, 'Not this computer’s.']])
})

/** A session whose proxy config answers `rule` for every URL. */
function systemProxy(rule: string) {
  return { resolveProxy: async () => rule, forceReloadProxyConfig: async () => undefined }
}

/** A WebSocket server that only accepts the upgrade, enough for a dial to open. */
async function upgradeServer(
  onOpen?: (socket: Duplex) => void,
): Promise<{ port: number; close: () => void }> {
  const server = createServer()
  const upgraded: Duplex[] = []

  server.on('upgrade', (req, socket) => {
    upgraded.push(socket)
    // SHA-1 is what RFC 6455 requires for the handshake; nothing here is secret.
    // eslint-disable-next-line sonarjs/hashing
    const accept = createHash('sha1')
      .update(`${String(req.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')

    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    onOpen?.(socket)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))

  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      for (const socket of upgraded) socket.destroy()
      server.close()
    },
  }
}

test('a dial goes through the proxy the system gives for the backend', async () => {
  const backend = await upgradeServer()
  const tunneled: string[] = []
  const proxy = createServer().on('connect', (req, client) => {
    tunneled.push(String(req.url))
    const [host = '', port = ''] = String(req.url).split(':')
    const upstream = connect(Number(port), host, () => {
      client.on('error', () => upstream.destroy())
      upstream.on('error', () => client.destroy())
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(client).pipe(upstream)
    })
  })

  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)))
  const proxyPort = (proxy.address() as AddressInfo).port
  const url = `http://127.0.0.1:${String(backend.port)}/agent/devices/d/runtime-tunnel`

  await routeBackendSocketsThroughSystemProxy(
    systemProxy(`PROXY 127.0.0.1:${String(proxyPort)}; DIRECT`),
    url,
  )
  const socket = dialBackend(url, { authorization: 'Bearer t' })

  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve)
    socket.addEventListener('error', reject)
  })
  socket.close()
  await routeBackendSocketsThroughSystemProxy(systemProxy('DIRECT'), url)
  proxy.close()
  proxy.closeAllConnections()
  backend.close()

  assert.deepEqual(tunneled, [`127.0.0.1:${String(backend.port)}`])
})

test('a proxy lookup that never answers lets the runtime start anyway', async () => {
  const stuck = {
    resolveProxy: () => new Promise<string>(() => {}),
    forceReloadProxyConfig: () => new Promise<void>(() => {}),
  }
  const started = Date.now()

  await routeBackendSocketsThroughSystemProxy(stuck, 'http://127.0.0.1:1', 50)

  assert.ok(Date.now() - started < 1000)
})

/** An HTTP CONNECT proxy that records each target it tunnels to. */
async function connectProxy(): Promise<{ port: number; tunneled: string[]; close: () => void }> {
  const tunneled: string[] = []
  const proxy = createServer().on('connect', (req, client) => {
    tunneled.push(String(req.url))
    const [host = '', port = ''] = String(req.url).split(':')
    const upstream = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(client).pipe(upstream)
    })

    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
  })

  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)))

  return {
    port: (proxy.address() as AddressInfo).port,
    tunneled,
    close: () => {
      proxy.close()
      proxy.closeAllConnections()
    },
  }
}

/** Dials once and reports whether the socket opened. */
function dialOutcome(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = dialBackend(url, { authorization: 'Bearer t' })

    socket.addEventListener('open', () => {
      socket.close()
      resolve(true)
    })
    socket.addEventListener('error', () => resolve(false))
  })
}

test('a dial that fails through one proxy tries the next proxy in the list', async () => {
  const backend = await upgradeServer()
  const dead = createServer().listen(0, '127.0.0.1')

  await new Promise((resolve) => dead.once('listening', resolve))
  const deadPort = (dead.address() as AddressInfo).port

  dead.close()
  const live = await connectProxy()
  const url = `http://127.0.0.1:${String(backend.port)}/agent/devices/d/runtime-tunnel`
  const rule = `PROXY 127.0.0.1:${String(deadPort)}; PROXY 127.0.0.1:${String(live.port)}`

  await routeBackendSocketsThroughSystemProxy(systemProxy(rule), url)
  const outcomes = [await dialOutcome(url), await dialOutcome(url), await dialOutcome(url)]

  await routeBackendSocketsThroughSystemProxy(systemProxy('DIRECT'), url)
  live.close()
  backend.close()

  assert.deepEqual(outcomes, [false, true, true])
  assert.deepEqual(live.tunneled, [
    `127.0.0.1:${String(backend.port)}`,
    `127.0.0.1:${String(backend.port)}`,
  ])
})

test('the proxy a dial opened through is kept for the MCP bridge', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nuphos-backend-proxy-'))
  // The app's data directory may not exist yet on a first run.
  const file = path.join(dir, 'local-runtime', 'backend-proxy')
  const kept = () => (existsSync(file) ? readFileSync(file, 'utf8') : undefined)
  const backend = await upgradeServer()
  const live = await connectProxy()
  const socks = await socksProxy()
  const url = `http://127.0.0.1:${String(backend.port)}/agent/devices/d/runtime-tunnel`
  const proxy = `127.0.0.1:${String(live.port)}`

  t.after(async () => {
    await routeBackendSocketsThroughSystemProxy(systemProxy('DIRECT'), url)
    live.close()
    socks.close()
    backend.close()
    rmSync(dir, { recursive: true, force: true })
  })
  keepBackendProxyIn(file)
  await routeBackendSocketsThroughSystemProxy(
    systemProxy(`PROXY 127.0.0.1:${String(await closedPort())}; PROXY ${proxy}`),
    url,
  )

  assert.equal(await dialOutcome(url), false)
  assert.equal(kept(), undefined, 'a proxy that did not connect is not kept')
  assert.equal(await dialOutcome(url), true)
  assert.equal(kept(), `http://${proxy}`)

  // A VPN switched off, or to SOCKS, which Node cannot use: the bridge must stop using it too.
  for (const rule of ['DIRECT', `SOCKS5 127.0.0.1:${String(socks.port)}`]) {
    keepBackendProxyIn(file)
    writeFileSync(file, `http://${proxy}`)
    await routeBackendSocketsThroughSystemProxy(systemProxy(rule), url)
    assert.equal(await dialOutcome(url), true, rule)
    assert.equal(kept(), '', rule)
  }
  assert.deepEqual(backendProxyEnv(), { NUPHOS_BACKEND_PROXY_FILE: file })
})

/** A SOCKS5 proxy without authentication that connects to the IPv4 address it is asked for. */
async function socksProxy() {
  const server = createTcpServer((client) => {
    client.on('error', () => {})
    client.once('data', () => {
      client.write(Buffer.from([5, 0]))
      client.once('data', (ask: Buffer) => {
        const upstream = connect(ask.readUInt16BE(8), [...ask.subarray(4, 8)].join('.'), () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
          upstream.pipe(client).pipe(upstream)
        })

        upstream.on('error', () => client.destroy())
      })
    })
  }).listen(0, '127.0.0.1')

  await new Promise((resolve) => server.once('listening', resolve))

  return { port: (server.address() as AddressInfo).port, close: () => server.close() }
}

/** A port nothing listens on, so a dial to it is refused. */
async function closedPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')

  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo

  server.close()

  return port
}

test('two failures that take turns are each reported once', async () => {
  const refused = await closedPort()
  const rejecting = createServer((_req, res) => res.writeHead(401).end()).listen(0, '127.0.0.1')

  await new Promise((resolve) => rejecting.once('listening', resolve))
  const { port } = rejecting.address() as AddressInfo

  failures.length = 0
  for (let round = 0; round < 3; round += 1) {
    await dial(`http://127.0.0.1:${String(refused)}/agent/devices/d/runtime-tunnel`)
    await dial(`http://127.0.0.1:${String(port)}/agent/devices/d/control`)
  }
  rejecting.close()

  assert.deepEqual(failures, [
    { host: `127.0.0.1:${String(refused)}`, code: 'ECONNREFUSED', $process_person_profile: false },
    {
      host: `127.0.0.1:${String(port)}`,
      code: 'handshake_rejected',
      $process_person_profile: false,
    },
  ])
})

test('proxies that fail differently in turn report each failure once', async () => {
  const refused = await closedPort()
  // Reset only after the CONNECT arrives: resetting on accept lets the client's write hit the dead
  // socket first, which macOS reports as EPIPE instead of ECONNRESET.
  const resetting = createTcpServer((socket) => socket.once('data', () => socket.resetAndDestroy()))

  await new Promise((resolve) => resetting.listen(0, '127.0.0.1', () => resolve(undefined)))
  const reset = (resetting.address() as AddressInfo).port
  const url = 'https://api.example.test/agent/devices/d/runtime-tunnel'

  await routeBackendSocketsThroughSystemProxy(
    systemProxy(`PROXY 127.0.0.1:${String(refused)}; PROXY 127.0.0.1:${String(reset)}`),
    url,
  )
  failures.length = 0
  for (let round = 0; round < 6; round += 1) await dial(url)
  await routeBackendSocketsThroughSystemProxy(systemProxy('DIRECT'), url)
  resetting.close()

  assert.deepEqual(failures, [
    { host: 'api.example.test', code: 'ECONNREFUSED', $process_person_profile: false },
    { host: 'api.example.test', code: 'ECONNRESET', $process_person_profile: false },
  ])
})

/** One unmasked text frame, as a server sends it. */
function textFrame(payload: string): Buffer {
  const length = Buffer.byteLength(payload)
  const header = Buffer.alloc(length < 126 ? 2 : 4)

  header[0] = 0x81
  header[1] = length < 126 ? length : 126
  if (length >= 126) header.writeUInt16BE(length, 2)

  return Buffer.concat([header, Buffer.from(payload)])
}

test('a message that takes longer than the idle timeout to arrive does not drop the tunnel', async (t) => {
  const large = textFrame(JSON.stringify({ t: 'data', s: 's1', d: 'x'.repeat(60_000) }))
  // One per connection: a redial must not take over the timer of the one before it.
  const sending: ReturnType<typeof setInterval>[] = []
  let dials = 0
  const backend = await upgradeServer((socket) => {
    socket.on('error', () => {})
    // Pinging this often leaves the computer 600ms of silence; the message takes twice that.
    socket.write(textFrame(JSON.stringify({ t: 'ping', every: 250 })))
    let sent = 0
    const sends = setInterval(() => {
      socket.write(large.subarray(sent, sent + 5_000))
      sent += 5_000
      if (sent >= large.length) clearInterval(sends)
    }, 100)

    sending.push(sends)
  })
  const client = new RuntimeTunnelClient({
    connectBackend: () => {
      dials += 1

      return dialBackend(`http://127.0.0.1:${String(backend.port)}/slow`, {})
    },
    connectRuntime: () => null,
    status: () => ({ agents: {} }),
  })

  t.after(() => {
    sending.forEach((timer) => clearInterval(timer))
    client.stop()
    backend.close()
  })
  client.start()
  await new Promise((resolve) => setTimeout(resolve, 1_500))

  assert.equal(dials, 1)
})
