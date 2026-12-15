// The image sets scripts/docs-shots.sh takes (docs/screenshots.md); a set's shots are the tests
// in scripts/shots/<set>.ts, titled with their ids. `bun sets.ts <set>` prints one set as JSON.

/** The app's own locale codes (apps/desktop/src/i18n). */
export const locales = ['en', 'zh-TW', 'zh-CN'] as const

/** The moment every shot shows: the window's clock, and the times the seed writes. */
export const NOW = new Date(process.env.DOCS_SHOTS_NOW ?? '2026-11-02T09:00:00Z')
export type Locale = (typeof locales)[number]
export type Theme = 'light' | 'dark'

// Each locale's folder on the docs site, its `{docs}`: apps/docs/docs.json names the Chinese
// languages by script, zh-Hant and zh-Hans, where the app says zh-TW and zh-CN.
export const docsFolders: Record<Locale, string> = {
  en: '',
  'zh-TW': 'zh-Hant/',
  'zh-CN': 'zh-Hans/',
}

export type ShotSet = {
  /** Where the set's images go, from the repository root, unless [out] says otherwise. */
  out?: string
  /** An image's path in <out>: {locale}, {docs} (the locale's docsFolders), {theme} and {id}. */
  file: string
  /** Device pixels per CSS pixel. */
  scale: number
  /** The most kilobytes one image may take; the script lowers the quality to fit. */
  budget: number
  /** Whether a full run first empties the folders it writes into, so a removed shot's image goes. */
  clean: boolean
  /** The locales a run takes, unless DOCS_SHOTS_LOCALES (say `zh-TW,zh-CN`) picks some of them. */
  locales: Locale[]
  themes: Theme[]
}

export const sets: Record<string, ShotSet> = {
  // The Mintlify site, with the Chinese pages under zh-Hant/ and zh-Hans/.
  docs: {
    out: 'apps/docs',
    file: '{docs}images/shots/{id}-{theme}.avif',
    scale: 2,
    budget: 150,
    clean: true,
    locales: ['en', 'zh-TW', 'zh-CN'],
    themes: ['light', 'dark'],
  },
}

if (import.meta.main) {
  const name = process.argv[2] ?? 'docs'
  const set = sets[name]

  if (!set) {
    console.error(`No image set "${name}"; there are: ${Object.keys(sets).join(', ')}`)
    process.exit(1)
  }
  console.log(JSON.stringify({ ...set, docs: docsFolders }))
}
