// Monid run ids are ULIDs.
const RUN = '[0-9A-Za-z]{26}'

/**
 * What a team may call on Monid with the deployment's key: finding and reading
 * endpoints, and one-off runs. The wallet, keys, tenants, webhooks, controls and
 * the resources a run can leave behind (phone numbers, machines, domains...)
 * are the operator's and are refused.
 */
const ALLOWED: { method: string; path: RegExp }[] = [
  { method: 'POST', path: /^\/v1\/discover(?:\/(?:endpoints|categories|providers))?$/u },
  { method: 'POST', path: /^\/v1\/inspect$/u },
  { method: 'GET', path: /^\/v1\/endpoints$/u },
  { method: 'POST', path: /^\/v1\/run$/u },
  { method: 'GET', path: new RegExp(`^/v1/runs(?:/${RUN})?$`, 'u') },
  { method: 'POST', path: new RegExp(`^/v1/runs/${RUN}/stop$`, 'u') },
]

/**
 * The Monid path for a proxied request, or null when it may not be called.
 * `rawPath` is the path exactly as it arrived, before any decoding: no allowed
 * path needs an escape, a backslash, a control character or an empty or dot
 * segment, so any of them is refused rather than decoded and matched, and
 * `/v1/discover/../resources`, `%2e%2e`, `%2f` and `//` never reach Monid.
 */
export function monidUpstreamPath(method: string, rawPath: string): string | null {
  // eslint-disable-next-line no-control-regex -- control characters are what it refuses
  if (!rawPath.startsWith('/') || /[%\\\u0000-\u001f\u007f]/u.test(rawPath)) return null
  const segments = rawPath.slice(1).split('/')

  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null
  }
  const upper = method.toUpperCase()

  return ALLOWED.some((route) => route.method === upper && route.path.test(rawPath))
    ? rawPath
    : null
}

/** The path of a request URL as sent, without the URL parser's normalization. */
export function rawRequestPath(url: string): string {
  const start = url.indexOf('/', url.indexOf('//') + 2)

  if (start < 0) return '/'
  const end = url.search(/[?#]/u)

  return end < 0 ? url.slice(start) : url.slice(start, end)
}
