// What a pageview says about where the person is. The in-app address can carry
// what they are looking at in its query string (a file path on the Files page,
// a visited address in the built-in browser), so a pageview never reports a
// query string or fragment, whatever location the caller passes.

type Location = { pathname: string; href: string }

function withoutQuery(value: string): string {
  return value.split(/[?#]/, 1)[0]
}

/** The location a pageview reports: the path alone. */
export function pageviewLocation(location: Location): Location {
  return {
    pathname: withoutQuery(location.pathname),
    href: withoutQuery(location.href),
  }
}
