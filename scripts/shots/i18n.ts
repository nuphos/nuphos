// The app's text in the shot's locale, keyed by its English text (apps/desktop/src/i18n), so
// `t('Invite')` finds the Invite button in every locale. Text the app does not translate, such as
// the seed's or a runtime's label from the backend, stays as it is.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { test } from '@playwright/test'

import { englishText, fillText } from '../../apps/desktop/src/i18n/languages.ts'

import type { Locale } from './sets.ts'

const LOCALES = join(import.meta.dirname, '../../apps/desktop/src/i18n/locales')
const loaded = new Map<Locale, Record<string, string>>()

function messages(locale: Locale) {
  let each = loaded.get(locale)

  if (!each) {
    each =
      locale === 'en'
        ? {}
        : (JSON.parse(readFileSync(join(LOCALES, `${locale}.json`), 'utf8')) as Record<
            string,
            string
          >)
    loaded.set(locale, each)
  }

  return each
}

/** The text the app shows for `text` in this test's locale, with its placeholders filled. */
export function t(text: string, vars?: Record<string, string | number>) {
  const { locale } = test.info().project.metadata as { locale: Locale }

  return fillText(messages(locale)[text] ?? englishText(text), vars)
}

/** Matches text that starts with `text`, up to its first placeholder: `start('Runtime: {label}')`. */
export const start = (text: string) => new RegExp(`^${escape(t(text).split(/\{\w+\}/)[0]!)}`)

/** Matches text that holds `shown` anywhere. */
export const has = (shown: string) => new RegExp(escape(shown))

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
