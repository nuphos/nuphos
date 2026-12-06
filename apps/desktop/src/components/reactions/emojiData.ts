import type { Locale } from '../../i18n'
import type { EmojiData, EmojiDataResolver } from 'frimousse'

type RawEmoji = {
  emoji: string
  label: string
  group?: number
  subgroup?: number
  version: number
  tags?: string[]
}

type RawMessages = {
  groups: { key: string; message: string; order: number }[]
  subgroups: { key: string; message: string; order: number }[]
  skinTones: { key: string; message: string }[]
}

type Loader = () => Promise<[{ default: unknown }, { default: unknown }]>

// One entry per app locale, spelled out so the bundle carries these and no
// other emojibase locale. Each loads on first open of the picker, from the app
// itself: nothing is fetched from a CDN. Emojibase has no Indonesian names.
const LOADERS: Record<Locale, { locale: string; load: Loader }> = {
  en: {
    locale: 'en',
    load: () =>
      Promise.all([
        import('emojibase-data/en/data.json'),
        import('emojibase-data/en/messages.json'),
      ]),
  },
  id: {
    locale: 'en',
    load: () =>
      Promise.all([
        import('emojibase-data/en/data.json'),
        import('emojibase-data/en/messages.json'),
      ]),
  },
  es: {
    locale: 'es',
    load: () =>
      Promise.all([
        import('emojibase-data/es/data.json'),
        import('emojibase-data/es/messages.json'),
      ]),
  },
  fr: {
    locale: 'fr',
    load: () =>
      Promise.all([
        import('emojibase-data/fr/data.json'),
        import('emojibase-data/fr/messages.json'),
      ]),
  },
  ja: {
    locale: 'ja',
    load: () =>
      Promise.all([
        import('emojibase-data/ja/data.json'),
        import('emojibase-data/ja/messages.json'),
      ]),
  },
  ko: {
    locale: 'ko',
    load: () =>
      Promise.all([
        import('emojibase-data/ko/data.json'),
        import('emojibase-data/ko/messages.json'),
      ]),
  },
  th: {
    locale: 'th',
    load: () =>
      Promise.all([
        import('emojibase-data/th/data.json'),
        import('emojibase-data/th/messages.json'),
      ]),
  },
  'zh-CN': {
    locale: 'zh',
    load: () =>
      Promise.all([
        import('emojibase-data/zh/data.json'),
        import('emojibase-data/zh/messages.json'),
      ]),
  },
  'zh-TW': {
    locale: 'zh-hant',
    load: () =>
      Promise.all([
        import('emojibase-data/zh-hant/data.json'),
        import('emojibase-data/zh-hant/messages.json'),
      ]),
  },
}

/** The emojibase locale the picker names emoji in for an app locale. */
export function emojiLocale(appLocale: Locale): string {
  return LOADERS[appLocale].locale
}

// The newest emoji the backend takes as a reaction: it checks each against
// `\p{RGI_Emoji}`, which knows Emoji 17 and not the 18 emojibase already has.
const NEWEST_ACCEPTED_VERSION = 17

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** Emojibase data in the shape the picker takes, as frimousse builds it from its CDN. */
export function toEmojiData(locale: string, raw: RawEmoji[], messages: RawMessages): EmojiData {
  const flags = new Set(
    messages.subgroups
      .filter((subgroup) => subgroup.key === 'country-flag' || subgroup.key === 'subdivision-flag')
      .map((subgroup) => subgroup.order),
  )
  // No skin tone choice in reactions: every emoji is offered in its default tone.
  const skinTones = Object.fromEntries(
    messages.skinTones.map((tone) => [tone.key, capitalize(tone.message)]),
  ) as EmojiData['skinTones']

  return {
    locale,
    categories: messages.groups
      .filter((group) => group.key !== 'component')
      .map((group) => ({ index: group.order, label: capitalize(group.message) })),
    emojis: raw.flatMap((emoji) =>
      emoji.group === undefined || emoji.version > NEWEST_ACCEPTED_VERSION
        ? []
        : [
            {
              emoji: emoji.emoji,
              category: emoji.group,
              version: emoji.version,
              label: capitalize(emoji.label),
              tags: emoji.tags ?? [],
              ...(emoji.subgroup !== undefined && flags.has(emoji.subgroup)
                ? { countryFlag: true as const }
                : {}),
            },
          ],
    ),
    skinTones,
  }
}

const cache = new Map<string, Promise<EmojiData>>()

/** Loads the bundled emoji names for an app locale, once. */
export function loadEmojiData(appLocale: Locale): Promise<EmojiData> {
  const { locale, load } = LOADERS[appLocale]
  let data = cache.get(locale)

  if (!data) {
    data = load().then(([emojis, messages]) =>
      toEmojiData(locale, emojis.default as RawEmoji[], messages.default as RawMessages),
    )
    // A failed load is tried again on the next open.
    data.catch(() => cache.delete(locale))
    cache.set(locale, data)
  }

  return data
}

export function emojiDataResolver(appLocale: Locale): EmojiDataResolver {
  return () => loadEmojiData(appLocale)
}
