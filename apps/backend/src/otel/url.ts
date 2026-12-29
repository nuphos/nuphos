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

// `name=`, `"name":` and `\"name\":`, read from the start of the name so a long word costs once.
const NAMED_VALUE = /(?<![\w-])([\w-]+)[\\"']*\s*[=:]/g

// A parameter can carry a URL or JSON of its own (a redirect, a callback), written in many ways.
// When anything in it would be hidden, the whole value is.
function nestedValue(value: string): string {
  const text = value
    .replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .trim()
  const url = URL.parse(text, 'http://relative.invalid')
  const hides =
    [...text.matchAll(NAMED_VALUE)].some(([, name]) => SECRET_PARAM.test(name ?? '')) ||
    (url !== null &&
      (url.username !== '' ||
        url.password !== '' ||
        redactPath(url.pathname, url.hostname) !== url.pathname))

  return hides ? '***' : value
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
