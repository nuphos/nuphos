// What a URL may carry that a trace must not keep. Traces last longer and are read by more people
// than the request, so this leans towards hiding too much.

// Matched against the parameter's name: webhook ?secret=, OAuth client_secret and code, signed URLs.
const SECRET_PARAM = /secret|token|key|passw|pwd|credential|signature|auth|^sig$|^code$/i

// Paths where what follows the first group is the credential itself.
const SECRET_PATHS = [
  /(\/bot)\d+:[\w-]+/, // Telegram
  /(\/(?:webhooks|interactions)\/\d+\/)[^/]+/, // Discord
  /(\/open-apis\/bot\/v2\/hook\/)[^/]+/, // Lark
  /(\/push\/(?:devices|live-activities)\/)[^/]+/, // our push tokens
]
const SLACK_HOOK_PATH = /^(\/[^/]+\/).+/

export function tracePath(url: URL): string {
  const paths = url.hostname === 'hooks.slack.com' ? [SLACK_HOOK_PATH] : SECRET_PATHS

  return paths.reduce((path, secret) => path.replace(secret, '$1***'), url.pathname)
}

export function traceQuery(url: URL): string | undefined {
  if (!url.search) return undefined
  const params = new URLSearchParams(url.search)
  const secret = [...params.keys()].filter((name) => SECRET_PARAM.test(name))

  for (const name of secret) params.set(name, '***')

  return secret.length > 0 ? params.toString() : url.search.slice(1)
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
