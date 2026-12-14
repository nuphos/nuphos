import type { Context } from 'hono'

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

/** `url` as this request may read it: an agent conversation gets it without its secrets. */
export function urlForReader(c: Context | undefined, url: string): string {
  return (c?.var as { conversationAgent?: unknown } | undefined)?.conversationAgent
    ? withoutUrlSecrets(url)
    : url
}
