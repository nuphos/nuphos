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

export function nuphosBridgeMcpServers(servers, env = process.env, execPath = process.execPath) {
  const dir = env.OPENAB_CREDENTIALS_DIR
  if (!dir || !Array.isArray(servers)) return servers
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
      env: [{ name: 'OPENAB_CREDENTIALS_DIR', value: dir }],
    }
  })
}
