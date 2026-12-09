/** The connectors a new Bot's owner picked during onboarding, kept for its first chat. */
export const onboardingConnectorNames = [
  'Gmail',
  'Google Drive',
  'Google Calendar',
  'Google Sheets',
  'Google Docs',
  'Google Slides',
  'Linear',
  'Jira',
  'Asana',
  'Trello',
  'Plaud',
  'GitHub',
  'Sentry',
] as const

export type OnboardingConnectorName = (typeof onboardingConnectorNames)[number]

/** A small read-only first task per tool, in English and Traditional Chinese, as on iOS. */
const TRY_TASKS: Record<OnboardingConnectorName, { en: string; zhTW: string }> = {
  Gmail: {
    en: 'sum up my three most recent emails without sending anything',
    zhTW: '摘要我最近的三封信，只讀不寄',
  },
  'Google Drive': {
    en: 'list up to three files I edited recently without changing anything',
    zhTW: '列出我最近編輯過的最多三個檔案，不做任何修改',
  },
  'Google Calendar': {
    en: 'list my next three events without changing anything',
    zhTW: '列出我接下來的三個行程，不做任何修改',
  },
  'Google Sheets': {
    en: 'ask me for a link to a spreadsheet, then read its title and first rows without changing anything',
    zhTW: '向我索取一份試算表的連結，讀取它的標題和前幾列，不做任何修改',
  },
  'Google Docs': {
    en: 'ask me for a link to a document, then read its title and first paragraph without changing anything',
    zhTW: '向我索取一份文件的連結，讀取它的標題和第一段，不做任何修改',
  },
  'Google Slides': {
    en: 'ask me for a link to a presentation, then read its title and slide titles without changing anything',
    zhTW: '向我索取一份簡報的連結，讀取它的標題和各張投影片的標題，不做任何修改',
  },
  Linear: { en: 'list up to three of my open issues', zhTW: '列出我手上最多三筆待辦事項' },
  Jira: { en: 'list up to three tickets assigned to me', zhTW: '列出最多三張指派給我的工單' },
  Asana: { en: 'list up to three of my open tasks', zhTW: '列出我手上最多三個未完成的任務' },
  Trello: { en: 'sum up up to three cards on my boards', zhTW: '摘要我看板上最多三張卡片' },
  Plaud: { en: 'sum up my most recent recording', zhTW: '摘要我最近的一段錄音' },
  GitHub: {
    en: 'list up to three recent pull requests or issues that need my attention',
    zhTW: '列出最多三個需要我注意的 PR 或 issue',
  },
  Sentry: { en: 'list up to three recent unresolved errors', zhTW: '列出最多三個最近未解決的錯誤' },
}

/** What a tool's Try button sends once it is connected, in the onboarding language. */
export function tryPrompt(name: OnboardingConnectorName, language: string) {
  const task = TRY_TASKS[name]

  if (language === 'zh-TW') return `${name} 已連接。請${task.zhTW}，用繁體中文說明。`
  const spoken = new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language

  return `${name} is connected. Please ${task.en}, and reply in ${spoken}.`
}

const storageKey = (channelId: string) => `nuphos.onboardingConnectors.${channelId}`

function known(name: unknown): name is OnboardingConnectorName {
  return onboardingConnectorNames.includes(name as OnboardingConnectorName)
}

export function rememberOnboardingConnectors(channelId: string, names: readonly string[]) {
  const picked = names.filter(known)

  if (picked.length) localStorage.setItem(storageKey(channelId), JSON.stringify(picked))
  else localStorage.removeItem(storageKey(channelId))
}

export function readOnboardingConnectors(channelId: string): OnboardingConnectorName[] {
  try {
    const names: unknown = JSON.parse(localStorage.getItem(storageKey(channelId)) ?? '[]')

    return Array.isArray(names) ? names.filter(known) : []
  } catch {
    return []
  }
}
