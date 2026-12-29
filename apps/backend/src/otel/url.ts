// What a URL may carry that a trace or log must not keep. Both last longer and are read by more
// people than the request, so this leans towards hiding too much.

// Matched against the parameter's name: webhook ?secret=, OAuth client_secret and code, signed URLs.
const SECRET_PARAM =
  /secret|token|key|passw|pwd|credential|signature|auth|^(sig|code|state|ticket|handle|user_?code)$/i

// Paths where what follows the first group is the credential itself.
const SECRET_PATHS = [
  /(\/bot)\d+(?::|%3A)[\w%-]+/i, // Telegram
  /(\/(?:webhooks|interactions)\/\d+\/)[^/]+/i, // Discord
  /(\/open-apis\/bot\/v2\/hook\/)[^/]+/i, // Lark
  /(\/push\/(?:devices|live-activities)\/)[^/]+/i, // our push tokens
  /(\/(?:start-oauth|connector-oauth|discord-installations\/oauth|cloudflare-app\/result)\/)[^/]+/i, // our OAuth state
]
// Hosts with their own shape, checked instead of the list above.
const HOST_PATHS = new Map([
  ['hooks.slack.com', /^(\/[^/]+\/).+/],
  ['files.slack.com', /^(\/upload\/v1\/).+/], // the upload URL needs no other credential
])

export function redactPath(path: string, hostname = ''): string {
  const own = HOST_PATHS.get(hostname)

  return (own ? [own] : SECRET_PATHS).reduce((left, secret) => left.replace(secret, '$1***'), path)
}

export function tracePath(url: URL): string {
  return redactPath(url.pathname, url.hostname)
}

const HTTP_URL = /^https?:\/\//i

// A URL handed on inside a parameter (a redirect, a callback) keeps to the same rule, one level
// deep. One that carries a URL of its own is hidden whole: anyone can send a long chain of them.
function nestedValue(value: string): string {
  if (!HTTP_URL.test(value) || !URL.canParse(value)) return value
  const inner = new URL(value)

  if ([...inner.searchParams.values()].some((nested) => HTTP_URL.test(nested))) return '***'
  const safe = traceUrl(inner)

  return safe === inner.toString() ? value : safe
}

export function traceQuery(url: URL): string | undefined {
  if (!url.search) return undefined
  const params = [...new URLSearchParams(url.search)]
  const safe = params.map(([name, value]): [string, string] => [
    name,
    SECRET_PARAM.test(name) ? '***' : nestedValue(value),
  ])

  if (safe.every(([, value], i) => value === params[i]?.[1])) return url.search.slice(1)

  return new URLSearchParams(safe).toString()
}

/** The whole URL, without userinfo or fragment. */
export function traceUrl(url: URL): string {
  const clone = new URL(url)

  clone.username = ''
  clone.password = ''
  clone.hash = ''
  clone.pathname = tracePath(url)
  clone.search = traceQuery(url) ?? ''

  return clone.toString()
}
