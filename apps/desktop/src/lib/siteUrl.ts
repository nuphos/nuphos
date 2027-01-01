import type { Locale } from '../i18n/languages'

const SITE = 'https://nuphos.ai/'

/** The website's languages other than English, which has no prefix; French has no website version. */
export const SITE_LANGUAGES: readonly Locale[] = ['zh-TW', 'zh-CN', 'ja', 'ko', 'th', 'id', 'es']

/** An English website address in the app's language, or as it is when the website lacks that one. */
export function siteUrl(url: string, language: Locale): string {
  if (!SITE_LANGUAGES.includes(language) || !url.startsWith(SITE)) return url

  return `${SITE}${language}/${url.slice(SITE.length)}`
}

/** A changelog page in the app's language. Without `lang`, the website may switch it to a language it remembers. */
export function changelogUrl(url: string, language: Locale): string {
  const page = new URL(siteUrl(url, language))

  page.searchParams.set('lang', SITE_LANGUAGES.includes(language) ? language : 'en')

  return page.toString()
}
