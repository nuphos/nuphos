import { readFileSync as nuphosProxyRead } from 'node:fs'

// MCP clients fix HTTP headers when they connect, so a bearer-only Nuphos MCP
// server is run through the stdio bridge, which reads the current token from
// OPENAB_CREDENTIALS_DIR on every request. Input and output are ACP shapes.
// A team's own server is proxied by the backend over `pinnedFetch` (which supports
// SSE and keeps decrypted headers server-side), so the agent dials the backend
// `/mcp-servers/` proxy URL directly without the JSON-only stdio bridge.
function isBackendMcpProxyUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false
  try {
    return /\/mcp-servers\/[^/]+/.test(new URL(rawUrl).pathname)
  } catch {
    return false
  }
}

function isHttpUrl(value) {
  try {
    return /^https?:$/.test(new URL(value).protocol)
  } catch {
    return false
  }
}

// The proxy a desktop app's own connection to the backend opened through, which may be set only
// in the system settings. Read for each session, since a VPN can be switched on or off while the
// runtime stays up. Any proxy variable, even one Node cannot use, is the person's choice and wins.
function desktopProxy(env) {
  const file = env.NUPHOS_BACKEND_PROXY_FILE
  if (!file || Object.keys(env).some((key) => /^(https?|all)_proxy$/i.test(key) && env[key]))
    return undefined
  try {
    return nuphosProxyRead(file, 'utf8')
  } catch {
    return undefined
  }
}

// The proxy variables of `env` as Node's http and https agents take them. One that is not an
// http(s) URL is left out. Node reads no ALL_PROXY: as in curl, an http(s) one stands in for a
// scheme with no proxy of its own; a SOCKS one, which Node cannot use, is left out. `system` is
// a proxy to use when the environment has none.
export function nuphosProxyEnv(env, system) {
  const proxy = {}
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'])
    for (const name of [key, key.toLowerCase()])
      if (env[name] && (key === 'NO_PROXY' || isHttpUrl(env[name]))) proxy[name] = env[name]
  const all = [env.ALL_PROXY, env.all_proxy, system].find(isHttpUrl)
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY'])
    if (all && !proxy[key] && !proxy[key.toLowerCase()]) proxy[key] = all
  return proxy
}

export function nuphosBridgeMcpServers(servers, env = process.env, execPath = process.execPath) {
  const dir = env.OPENAB_CREDENTIALS_DIR
  if (!dir || !Array.isArray(servers)) return servers
  // The bridge gets only the env listed here, since an MCP client need not pass its own on:
  // the Node it runs on (Electron's on a desktop), Android's libraries and TMPDIR, and how
  // this computer reaches the backend, through a proxy or a TLS-inspecting gateway's CA.
  // Node's https ignores the proxy variables unless NODE_USE_ENV_PROXY is set, and with it
  // set, exits at startup on a proxy that is not an http(s) URL, such as `host:3128`.
  const passed = [
    'ELECTRON_RUN_AS_NODE',
    'LD_LIBRARY_PATH',
    'TMPDIR',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
  ].flatMap((name) => (env[name] ? [{ name, value: env[name] }] : []))
  const system = desktopProxy(env)
  const proxy = Object.entries(nuphosProxyEnv(env, system)).map(([name, value]) => ({
    name,
    value,
  }))
  // Nobody chose this proxy for the runtime, so the bridge may go around it when it fails.
  if (isHttpUrl(system)) proxy.push({ name: 'NUPHOS_PROXY_OPTIONAL', value: '1' })
  return servers.map((server) => {
    if (isBackendMcpProxyUrl(server?.url)) return server
    const headers = server?.type === 'http' && Array.isArray(server.headers) ? server.headers : []
    const [header] = headers
    const authorization =
      headers.length === 1 && header.name.toLowerCase() === 'authorization' ? header.value : ''
    if (!authorization.startsWith('Bearer ')) return server
    return {
      name: server.name,
      command: execPath,
      args: ['/opt/nuphos-runtime/mcp-http-bridge.mjs', server.url],
      env: [
        { name: 'OPENAB_CREDENTIALS_DIR', value: dir },
        { name: 'NODE_USE_ENV_PROXY', value: '1' },
        ...passed,
        ...proxy,
      ],
    }
  })
}
