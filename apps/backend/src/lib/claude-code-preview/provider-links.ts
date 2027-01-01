// No imports, like failure-words.ts: a computer that seals a turn's texts trims them too.

/**
 * Provider workspace and key management links embedded in upstream error text (such as
 * OpenRouter's `/workspaces/...` or `/settings/keys/...` URLs) are trimmed to the provider origin
 * so end users are not shown unactionable dashboard paths.
 */
const PROVIDER_MANAGEMENT_URL =
  /https?:\/\/(?:www\.)?openrouter\.ai\/(?:workspaces|keys|settings\/keys)\/[^\s"'<>()`*\]]+/giu
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':'])

export function sanitizeUpstreamErrorText(text: string): string {
  return text.replace(PROVIDER_MANAGEMENT_URL, (url) => {
    let end = url.length

    while (end > 0 && TRAILING_PUNCTUATION.has(url.charAt(end - 1))) end -= 1

    return `https://openrouter.ai${url.slice(end)}`
  })
}
