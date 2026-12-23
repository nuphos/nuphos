// What a pageview says about where the person is. The in-app address can carry
// what they are looking at in its query string (a file path on the Files page,
// a visited address in the built-in browser), so only the page itself and the
// few parameters below, which name no content, are reported.

type Location = { pathname: string; href: string }

// Ids and switches that change which view of a page is shown, never content.
const KEPT_PARAMS = ['artifact', 'version', 'add-modal-opened']

function withoutQuery(value: string): string {
  return value.split(/[?#]/, 1)[0]
}

function keptQuery(value: string): string {
  const withoutFragment = value.split('#', 1)[0]
  const start = withoutFragment.indexOf('?')

  if (start < 0) return ''
  const params = new URLSearchParams(withoutFragment.slice(start + 1))
  const kept = new URLSearchParams()

  for (const key of KEPT_PARAMS) {
    const param = params.get(key)

    if (param !== null) kept.set(key, param)
  }
  const query = kept.toString()

  return query ? `?${query}` : ''
}

/** The location a pageview reports: the page, and only the parameters known to name no content. */
export function pageviewLocation(location: Location): Location {
  return {
    pathname: withoutQuery(location.pathname),
    href: `${withoutQuery(location.href)}${keptQuery(location.href)}`,
  }
}
