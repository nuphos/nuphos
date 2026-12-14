/** Where ATLAS_REDIS_URL points: one server, without Sentinel. */
export type RedisUrlTarget = {
  host: string
  port: number
  username?: string
  password?: string
  db: number
  tls?: { servername: string }
}

/**
 * Parses `redis://[user:password@]host[:port][/db]`, or `rediss://` for TLS.
 * Without a password in the URL, `fallbackPassword` (REDIS_PASSWORD) is used,
 * so the password can live in its own Secret.
 */
export function parseRedisUrl(raw: string, fallbackPassword?: string): RedisUrlTarget {
  let url: URL

  try {
    url = new URL(raw)
  } catch {
    // The URL may carry a password, so it is never echoed.
    throw new Error('ATLAS_REDIS_URL is not a valid URL')
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error('ATLAS_REDIS_URL must start with redis:// or rediss://')
  }
  if (!url.hostname) throw new Error('ATLAS_REDIS_URL must name a host')
  const port = url.port ? Number(url.port) : 6379
  const dbPath = url.pathname.replace(/^\//, '')
  const db = dbPath ? Number(dbPath) : 0

  if (!Number.isInteger(db) || db < 0) {
    throw new Error('ATLAS_REDIS_URL must name a database number, such as /0')
  }
  // WHATWG URL keeps IPv6 hosts bracketed; sockets want them bare.
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
  const username = url.username ? decodeURIComponent(url.username) : undefined
  const password = url.password ? decodeURIComponent(url.password) : fallbackPassword

  return {
    host,
    port,
    db,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(url.protocol === 'rediss:' ? { tls: { servername: host } } : {}),
  }
}
