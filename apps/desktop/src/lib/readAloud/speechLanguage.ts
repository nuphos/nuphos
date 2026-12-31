// Which language a reply is read in, and which installed voice reads it.
// One language per reply: mixed text is read through by the same voice.

export type SpeechLanguage = 'en' | 'ja' | 'ko' | 'th' | 'zh-CN' | 'zh-TW'

/** The structural part of SpeechSynthesisVoice this module needs. */
export type VoiceLike = {
  lang: string
  name: string
  localService: boolean
  default?: boolean
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const HANGUL = /\p{Script=Hangul}/gu
const THAI = /\p{Script=Thai}/gu
const HAN = /\p{Script=Han}/gu
const LATIN = /\p{Script=Latin}/gu

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

/** Kana means Japanese; otherwise the script with more letters than Latin wins.
 *  Chinese follows the UI's script: Simplified only for a zh-CN interface. */
export function detectSpeechLanguage(text: string, uiLocale: string): SpeechLanguage {
  if (KANA.test(text)) return 'ja'
  const latin = count(text, LATIN)

  if (count(text, HANGUL) > latin) return 'ko'
  if (count(text, THAI) > latin) return 'th'
  if (count(text, HAN) > latin) return uiLocale === 'zh-CN' ? 'zh-CN' : 'zh-TW'

  return 'en'
}

// Voice locales tried in order for each reading language.
const CANDIDATES: Record<SpeechLanguage, string[]> = {
  en: ['en-US', 'en-GB', 'en'],
  ja: ['ja-JP', 'ja'],
  ko: ['ko-KR', 'ko'],
  th: ['th-TH', 'th'],
  'zh-TW': ['zh-TW', 'zh-HK', 'zh-CN', 'zh'],
  'zh-CN': ['zh-CN', 'zh-TW', 'zh-HK', 'zh'],
}

const normalize = (lang: string) => lang.replace('_', '-').toLowerCase()

function matches(voice: VoiceLike, candidate: string): boolean {
  const lang = normalize(voice.lang)
  const want = candidate.toLowerCase()

  return want.includes('-') ? lang === want : lang === want || lang.startsWith(`${want}-`)
}

// macOS ships sound-effect voices and reports every voice as on-device, with
// the list in alphabetical order: without these, English would be read by "Albert".
const NOVELTY_VOICES = new Set([
  'Albert',
  'Bad News',
  'Bahh',
  'Bells',
  'Boing',
  'Bubbles',
  'Cellos',
  'Good News',
  'Jester',
  'Organ',
  'Superstar',
  'Trinoids',
  'Whisper',
  'Wobble',
  'Zarvox',
])
// macOS's older synthesizers: robotic English voices, and one voice per
// language named like "Eddy (Japanese (Japan))".
const LEGACY_VOICES = new Set(['Fred', 'Junior', 'Kathy', 'Ralph'])
const ELOQUENCE_VOICE = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley) \(/

function rank(v: VoiceLike): number {
  let score = v.default ? 1 : 0

  if (NOVELTY_VOICES.has(v.name)) score -= 8
  else if (LEGACY_VOICES.has(v.name) || ELOQUENCE_VOICE.test(v.name)) score -= 2

  return score
}

/** An on-device voice for `language`, or null when the device has none. Network
 *  voices are never used, so the reply's text stays on the device. The system
 *  default wins; novelty voices come last. */
export function pickVoice<V extends VoiceLike>(
  voices: readonly V[],
  language: SpeechLanguage,
): V | null {
  for (const candidate of CANDIDATES[language]) {
    const found = voices.filter((v) => v.localService && matches(v, candidate))

    if (found.length === 0) continue

    return [...found].sort((a, b) => rank(b) - rank(a))[0] ?? null
  }

  return null
}
