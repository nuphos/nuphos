// The words spoken in place of code, tables and links. They are read by the
// reply's voice, so they follow the reply's language, not the interface's: an
// English voice must not be handed Chinese cues, and the other way round.

import { toSpeakableText } from './speakableText.ts'
import { detectSpeechLanguage } from './speechLanguage.ts'

import type { SpeakableCues, SpeakableText } from './speakableText.ts'
import type { SpeechLanguage } from './speechLanguage.ts'

const CUES: Record<SpeechLanguage, SpeakableCues> = {
  en: {
    codeBlock: 'Code block skipped.',
    table: 'Table skipped.',
    code: 'code',
    link: 'link',
    truncated: 'The rest of this reply is on screen.',
  },
  ja: {
    codeBlock: 'コードは省略します。',
    table: '表は省略します。',
    code: 'コード',
    link: 'リンク',
    truncated: '長いため、続きは画面でご覧ください。',
  },
  ko: {
    codeBlock: '코드는 생략합니다.',
    table: '표는 생략합니다.',
    code: '코드',
    link: '링크',
    truncated: '내용이 길어 나머지는 화면에서 확인하세요.',
  },
  th: {
    codeBlock: 'ข้ามบล็อกโค้ด',
    table: 'ข้ามตาราง',
    code: 'โค้ด',
    link: 'ลิงก์',
    truncated: 'ส่วนที่เหลือของคำตอบนี้อยู่บนหน้าจอ',
  },
  'zh-TW': {
    codeBlock: '此處省略程式碼。',
    table: '此處省略表格。',
    code: '程式碼',
    link: '連結',
    truncated: '內容較長，其餘部分請在畫面上查看。',
  },
  'zh-CN': {
    codeBlock: '此处省略代码。',
    table: '此处省略表格。',
    code: '代码',
    link: '链接',
    truncated: '内容较长，其余部分请在屏幕上查看。',
  },
}

// For the detection pass: inline cues land in the text, so they must not count.
const NO_CUES: SpeakableCues = { codeBlock: '', table: '', code: '', link: '', truncated: '' }

export function cuesFor(language: SpeechLanguage): SpeakableCues {
  return CUES[language]
}

/** The reply's reading language, then its speakable text with cues in that
 *  language. The language comes from the reply's own words, never the cues. */
export function prepareSpeech(
  markdown: string,
  uiLocale: string,
): SpeakableText & { language: SpeechLanguage } {
  const { plain } = toSpeakableText(markdown, NO_CUES)
  const language = detectSpeechLanguage(plain, uiLocale)

  return { ...toSpeakableText(markdown, CUES[language]), language }
}
