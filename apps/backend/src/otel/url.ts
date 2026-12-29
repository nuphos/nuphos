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

// `name=` and `"name":`, read from the start of the name so a long word costs once. A bare `:`
// is left alone: `state:open` is a search, not a setting.
const NAMED_VALUE = /(?<![\w-])([\w-]+)(?:[\\"']*\s*=|\\*["'][\\"']*\s*:)/g
const HTTP_URL = /^https?:\/\//i
const NO_HOST = 'relative.invalid'

function carriesSecret(text: string): boolean {
  const named = [...text.matchAll(NAMED_VALUE)]

  if (named.some(([, name]) => SECRET_PARAM.test(name ?? ''))) return true
  const url = URL.parse(text, `http://${NO_HOST}`)

  if (!url) return false
  const params = [...url.searchParams]

  if (url.username || url.password || redactPath(url.pathname, url.hostname) !== url.pathname) {
    return true
  }
  if (params.some(([name]) => SECRET_PARAM.test(name))) return true

  // On a host of its own a fragment can be a token, and anyone can send a long chain of URLs.
  return (
    !['', NO_HOST].includes(url.hostname) &&
    (url.hash !== '' || params.some(([, value]) => HTTP_URL.test(value)))
  )
}

// A parameter can carry a URL or JSON of its own (a redirect, a callback), written in many ways.
// When anything in it would be hidden, the whole value is. It is read as written and decoded once
// more: decoding finds an encoded name, but can also turn an encoded `/` into the end of a host.
function nestedValue(value: string): string {
  const decoded = value.replace(/%([\da-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )

  return carriesSecret(value) || carriesSecret(decoded) ? '***' : value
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
