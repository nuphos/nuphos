/**
 * The URL without the parts that carry credentials: user info, query and
 * fragment. Anything else, including a string that is not a URL, comes back as it is.
 */
export function withoutUrlSecrets(value: string): string {
  if (!/^https?:\/\//i.test(value)) return value
  try {
    const url = new URL(value)

    return url.username || url.password || url.search || url.hash
      ? `${url.origin}${url.pathname}`
      : value
  } catch {
    return value
  }
}
